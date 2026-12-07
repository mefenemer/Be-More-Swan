/**
 * src/utils/site-audit-competitors.ts — what the Results tab's "Your competitors" card shows (2026-12-04).
 *
 * The old "What your competitors changed" card sat at the foot of the Website tab and showed the LAST check only, so
 * a competitor that changed its headline on Monday read "no change spotted" by the next week — while the "Changes
 * spotted" tile counted 30 days of them that nothing on screen listed. This builds both halves from what the checks
 * already saved, with no model and nothing fetched:
 *
 *   - changes: every change the main page's checks recorded in the last 30 days (site_audit_runs.changes, one
 *     `{ url, changes: string[] }` per competitor per run), newest first, per competitor;
 *   - facts:   a side-by-side from the latest main-page check's `pages` (site-extract.ts SitePage): headline, main
 *     button, prices and proof the shopper read on your page and on each competitor's.
 *
 * Pure: the handler (site-audits.ts `get`) does the reading.
 */
import type { SitePage } from './site-extract';

export const COMPETITOR_HISTORY_DAYS = 30;
/** Per competitor, so one busy rival can't make the card a wall. The count says how many there were. */
export const MAX_CHANGES_SHOWN = 12;

export interface PageFacts {
    headline: string | null;
    button: string | null;
    priceCount: number;
    prices: string[];
    proofCount: number;
    proof: string[];
}

/**
 * The "Against competitors" check that compares the very field a change was recorded in (2026-12-05). Exact, not a
 * guess: a change line starts with its field's label (site-extract.ts FIELD_LABEL / describeChanges), and each of
 * these checks (site-score.ts) reads only that field — proof_vs counts proofSnippets, pricing_vs pricingSignals,
 * schema_vs schemaTypes, cta_vs the primary buttons. Headline, title, description and section-heading changes feed
 * no check, so they get none. tests/mystery-shopper-followups.test.ts keeps the labels and ids in step.
 */
export const CHECK_FOR_CHANGE: ReadonlyArray<readonly [prefix: string, checkId: string]> = [
    ['Proof ', 'proof_vs'],
    ['Pricing ', 'pricing_vs'],
    ['Structured data ', 'schema_vs'],
    ['Main button ', 'cta_vs'],
];

export function checkForChange(text: string): string | null {
    for (const [prefix, id] of CHECK_FOR_CHANGE) if (text.startsWith(prefix)) return id;
    return null;
}

export interface CompetitorChange {
    at: string;
    text: string;
    /** The competitor check that compares this field (CHECK_FOR_CHANGE); absent when none does. */
    checkId?: string;
}

export interface CompetitorView {
    url: string;
    /** Newest first, at most MAX_CHANGES_SHOWN. */
    changes: CompetitorChange[];
    /** Every change in the window, including those not shown. */
    changeCount: number;
    /** Changes in the last 7 days (the Website tab's pointer), counted before the cap. */
    weekCount: number;
    /** What the latest check read on their page; null when it couldn't read it or hasn't yet. */
    facts: PageFacts | null;
}

export interface CompetitorsPayload {
    days: number;
    /** When the side-by-side was read (the latest main-page check). */
    readAt: string | null;
    you: PageFacts | null;
    competitors: CompetitorView[];
}

const words = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
// Same normalising as site-audit.ts samePage: a saved "https://www.rival.com/" matches a recorded "https://rival.com".
const keyOf = (u: unknown): string => String(u ?? '').trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const iso = (d: unknown): string => {
    const t = d instanceof Date ? d : new Date(String(d));
    return Number.isNaN(t.getTime()) ? '' : t.toISOString();
};

/** The few things a buyer compares at a glance, from one read of a page. */
export function pageFacts(page: SitePage | null | undefined): PageFacts | null {
    if (!page || typeof page !== 'object' || page.thin) return null;
    const list = (xs: unknown): string[] => (Array.isArray(xs) ? xs.map(words).filter(Boolean) : []);
    const h1 = list(page.hero?.h1);
    const ctas = Array.isArray(page.hero?.primaryCtas) ? page.hero.primaryCtas.map((c) => words(c?.text)).filter(Boolean) : [];
    const prices = list(page.structure?.pricingSignals);
    const proof = list(page.structure?.proofSnippets);
    return {
        headline: h1[0] ? clip(h1[0], 140) : null,
        button: ctas[0] ? clip(ctas[0], 60) : null,
        priceCount: prices.length,
        prices: prices.slice(0, 2).map((p) => clip(p, 90)),
        proofCount: proof.length,
        proof: proof.slice(0, 2).map((p) => clip(p, 140)),
    };
}

/**
 * The card's data. `urls` are the competitors saved now (in Settings order); a competitor taken off the list keeps no
 * row. `rows` are main-page checks from the window, any order; `pages` is the latest main-page check's `pages`.
 */
export function competitorsPayload(input: {
    urls: readonly string[];
    rows: ReadonlyArray<{ at: unknown; changes: unknown }>;
    pages: Record<string, SitePage> | null | undefined;
    readAt: unknown;
    siteKey: string;
    now?: Date;
}): CompetitorsPayload {
    const weekFrom = (input.now ?? new Date()).getTime() - 7 * 86_400_000;
    const byKey = new Map<string, CompetitorChange[]>();
    const rows = [...input.rows].sort((a, b) => iso(b.at).localeCompare(iso(a.at)));
    for (const row of rows) {
        if (!Array.isArray(row.changes)) continue;
        const at = iso(row.at);
        if (!at) continue;
        for (const c of row.changes as Array<{ url?: unknown; changes?: unknown }>) {
            if (!c || !Array.isArray(c.changes) || !c.changes.length) continue;
            const k = keyOf(c.url);
            const list = byKey.get(k) ?? [];
            for (const text of c.changes) {
                const t = words(text);
                if (!t) continue;
                const checkId = checkForChange(t);
                list.push(checkId ? { at, text: clip(t, 240), checkId } : { at, text: clip(t, 240) });
            }
            byKey.set(k, list);
        }
    }
    const pages = input.pages && typeof input.pages === 'object' ? input.pages : {};
    const pageByKey = new Map(Object.entries(pages).filter(([k]) => k !== input.siteKey).map(([k, p]) => [keyOf(k), p]));
    return {
        days: COMPETITOR_HISTORY_DAYS,
        readAt: input.readAt ? iso(input.readAt) || null : null,
        you: pageFacts(pages[input.siteKey]),
        competitors: input.urls.map((url) => {
            const all = byKey.get(keyOf(url)) ?? [];
            const weekCount = all.filter((c) => new Date(c.at).getTime() > weekFrom).length;
            return { url, changes: all.slice(0, MAX_CHANGES_SHOWN), changeCount: all.length, weekCount, facts: pageFacts(pageByKey.get(keyOf(url))) };
        }),
    };
}
