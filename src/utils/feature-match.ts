// src/utils/feature-match.ts — FR#93 "Already on our list" (owner, 2026-12-10).
//
// Requests only go public once Planned (PUBLIC_STATUSES), so customers can't see or vote on ideas we have
// but haven't planned, and submit them again. When a new submission closely matches one of those private
// requests, feature-requests.ts adds the person's vote to it instead of creating a duplicate, and tells
// them "We already have this on our list. We've added your vote." It never shows the private request.
//
// Matching is deterministic and deliberately strict (no AI call, no cost): word overlap between titles.
// Anything short of a confident match keeps today's behaviour, a new request for an admin to review or
// merge, so a wrong merge is far less likely than a missed one.

import type { FeatureStatus } from './feature-requests';

/** The not-public statuses a new submission can be counted against. Declined/duplicate are closed. */
export const MATCHABLE_PRIVATE_STATUSES: readonly FeatureStatus[] = ['pending_review', 'under_review', 'open', 'on_hold'];

/** What the customer is told. Never names or describes the private request. */
export const ALREADY_LISTED_MESSAGE = "We already have this on our list. We've added your vote.";
/** Their own earlier submission matched: nothing to add. */
export const ALREADY_YOURS_MESSAGE = "You've already sent us this idea. It's on our list.";

// Confident: most of the meaningful title words are shared, and at least three of them.
export const CONFIDENT_JACCARD = 0.6;
export const MIN_SHARED_WORDS = 3;
// Similar but not sure: still a new request (reported so tests and logs can tell it from "none").
export const UNCERTAIN_JACCARD = 0.35;

const STOPWORDS = new Set([
    'a', 'an', 'the', 'and', 'or', 'but', 'to', 'of', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'onto',
    'is', 'are', 'be', 'it', 'its', 'this', 'that', 'these', 'those', 'as', 'so', 'if', 'than', 'then',
    'i', 'we', 'you', 'my', 'our', 'your', 'me', 'us', 'they', 'them', 'their',
    'can', 'could', 'would', 'should', 'will', 'please', 'able', 'want', 'like', 'need', 'add', 'allow', 'let',
    'new', 'option', 'feature', 'ability', 'support', 'way', 'be', 'more', 'swan', 'bms', 'also', 'just',
]);

/** Light stemming so "posts"/"post" and "scheduling"/"schedule" meet. */
function stem(w: string): string {
    if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
    if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('es') && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
}

/** The meaningful words of a title, lower-cased and stemmed, each once. */
export function titleWords(text: string): Set<string> {
    const words = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOPWORDS.has(w));
    // Stem twice-trimmed forms consistently ("schedul" from both "scheduling" and "scheduled"; "schedule" → "schedule").
    return new Set(words.map(stem).map((w) => (w.endsWith('e') && w.length > 4 ? w.slice(0, -1) : w)));
}

export function jaccard(a: Set<string>, b: Set<string>): { score: number; shared: number } {
    if (!a.size || !b.size) return { score: 0, shared: 0 };
    let shared = 0;
    for (const w of a) if (b.has(w)) shared++;
    return { score: shared / (a.size + b.size - shared), shared };
}

export interface MatchCandidate { id: number; title: string; assistantRef: string | null; submittedBy: number | null }
export type FeatureMatch =
    | { kind: 'confident'; id: number; mine: boolean; score: number }
    | { kind: 'uncertain'; id: number; score: number }
    | { kind: 'none' };

/**
 * Pure: the best private request a new submission matches, and how sure. Requests about a different
 * assistant never match. Ties go to the lower id (the older request, the one people already merged into).
 */
export function matchPrivateRequest(
    submission: { title: string; assistantRef: string | null; userId: number },
    candidates: MatchCandidate[],
): FeatureMatch {
    const mine = titleWords(submission.title);
    let best: { c: MatchCandidate; score: number; shared: number } | null = null;
    for (const c of candidates) {
        if (submission.assistantRef && c.assistantRef && submission.assistantRef !== c.assistantRef) continue;
        const { score, shared } = jaccard(mine, titleWords(c.title));
        if (!best || score > best.score || (score === best.score && c.id < best.c.id)) best = { c, score, shared };
    }
    if (!best || best.score < UNCERTAIN_JACCARD) return { kind: 'none' };
    if (best.score >= CONFIDENT_JACCARD && best.shared >= MIN_SHARED_WORDS) {
        return { kind: 'confident', id: best.c.id, mine: best.c.submittedBy === submission.userId, score: best.score };
    }
    return { kind: 'uncertain', id: best.c.id, score: best.score };
}
