// src/utils/site-audit-live-text.ts — what a finished suggestion really says on the site.
//
// A suggested fix can carry [placeholders] ("from [your starting price] a month") for facts the check
// didn't have. The owner fills them in, so once the change is live the suggestion is NOT what the page
// says — yet Done showed it under "Now", brackets and all (2026-12-29). The run that confirmed the fix
// kept the page it read, so the real wording is looked up there: nothing extra is stored, and fixes
// finished before this existed read right too.

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { getDb } from '../../db/client';
import { siteAuditRuns } from '../../db/schema';
import type { SitePage } from './site-extract';

type Db = ReturnType<typeof getDb>;

const PLACEHOLDER = /\[[^\]]+\]/;
export const hasPlaceholder = (s: string | null | undefined): boolean => PLACEHOLDER.test(s ?? '');

/** The most words one placeholder can stand for: longer than that and the two halves are unrelated text. */
const MAX_FILL_WORDS = 15;
/** ...and at the very start or end, where only the sentence's edge stops it: past this it is other text, so no match. */
const MAX_EDGE_WORDS = 8;

type Word = { w: string; start: number; end: number };
const words = (s: string): Word[] => [...s.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ w: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));

const runAt = (text: Word[], at: number, part: string[]): boolean => at + part.length <= text.length && part.every((w, i) => text[at + i].w === w);

/**
 * The stretch of `line`, as written there, that is `suggested` with every placeholder filled in, or null.
 * The words around the placeholders must all be there, in order; punctuation and case may differ.
 */
function filledIn(suggested: string, line: string): string | null {
    const split = suggested.split(/\[[^\]]+\]/).map((p) => words(p).map((x) => x.w));
    const parts = split.filter((p) => p.length);
    const fixedWords = parts.reduce((n, p) => n + p.length, 0);
    if (fixedWords < 2) return null;   // "[number] agencies" would match any mention of agencies
    const opens = !split[0].length, closes = !split[split.length - 1].length;
    const text = words(line);
    const sentenceEnds = (i: number) => /[.!?…]["'”’)]*\s/.test(line.slice(text[i].end, text[i + 1].start));

    for (let i = 0; i < text.length; i++) {
        if (!runAt(text, i, parts[0])) continue;
        let first = i, last = i + parts[0].length - 1;
        let ok = true;
        for (const part of parts.slice(1)) {
            let at = -1;
            for (let j = last + 2; j <= last + 1 + MAX_FILL_WORDS && at < 0; j++) if (runAt(text, j, part)) at = j;
            if (at < 0) { ok = false; break; }
            last = at + part.length - 1;
        }
        if (!ok) continue;
        // A placeholder at either end has no words to stop at: it runs to the edge of its sentence.
        if (opens) {
            const from = first;
            while (first > 0 && from - first <= MAX_EDGE_WORDS && !sentenceEnds(first - 1)) first--;
            if (first === from || from - first > MAX_EDGE_WORDS) continue;
        }
        if (closes) {
            const from = last;
            while (last < text.length - 1 && last - from <= MAX_EDGE_WORDS && !sentenceEnds(last)) last++;
            if (last === from || last - from > MAX_EDGE_WORDS) continue;
        }
        // Two or so words prove little inside a long paragraph ("Plans from …"), but do as a whole headline.
        if (fixedWords < 3 && !(first === 0 && last === text.length - 1)) continue;
        // Keep what touches the outer words: "£", an opening quote, the full stop.
        let start = text[first].start, end = text[last].end;
        while (start > 0 && !/\s/.test(line[start - 1])) start--;
        while (end < line.length && !/\s/.test(line[end])) end++;
        const found = line.slice(start, end);
        // The reader shortens long text with "…": half a price is worse than none.
        if (found.includes('…') && !suggested.includes('…')) continue;
        return found;
    }
    return null;
}

/** What the page says where this suggestion was made, or null when it can't be found there. Pure. */
export function liveWording(suggested: string, page: SitePage): string | null {
    const lines = [
        ...page.hero.h1, page.hero.subheadline,
        ...page.hero.primaryCtas.map((x) => x.text),
        ...page.structure.h2, ...page.structure.h3,
        ...page.structure.ctas.map((x) => x.text),
        ...page.bodyExcerpt.split('\n'),
        ...page.structure.pricingSignals, ...page.structure.proofSnippets, ...page.structure.faqQuestions,
        page.seo.title, page.seo.description, page.seo.ogTitle,
    ];
    for (const line of lines) {
        const found = line ? filledIn(suggested, line) : null;
        if (found) return found;
    }
    return null;
}

/** The confirming checks whose page is read for one screen: a page is up to ~10 KB, and Done shows the newest first. */
const MAX_RUNS = 100;

/**
 * fix id → its real wording, for the finished fixes whose suggestion had a placeholder. One the page
 * doesn't show (reworded, or not confirmed by a check yet) is left out: the caller must then call the
 * text a suggestion, not what the site says.
 */
export async function loadLiveWording(
    db: Db, auditId: number,
    fixes: ReadonlyArray<{ id: number; status: string; afterText: string; verifiedRunId: number | null }>,
): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const wanted = fixes.filter((f) => f.status === 'done' && f.verifiedRunId !== null && hasPlaceholder(f.afterText));
    const runIds = [...new Set(wanted.map((f) => f.verifiedRunId!))].sort((a, b) => b - a).slice(0, MAX_RUNS);
    if (!runIds.length) return out;
    const rows = await db.select({ id: siteAuditRuns.id, page: sql<SitePage | null>`${siteAuditRuns.pages} -> 'site'` })
        .from(siteAuditRuns).where(and(eq(siteAuditRuns.auditId, auditId), inArray(siteAuditRuns.id, runIds)));
    const pages = new Map(rows.map((r) => [r.id, r.page]));
    for (const f of wanted) {
        const page = pages.get(f.verifiedRunId!);
        let text: string | null = null;
        // A page saved in an older shape costs this one card its live wording, never the whole tab.
        try { text = page ? liveWording(f.afterText, page) : null; }
        catch (err) { console.warn(`[site-audit] live wording of fix ${f.id} not read`, err instanceof Error ? err.message : err); }
        if (text) out.set(f.id, text);
    }
    return out;
}
