// src/lib/discovery-scoring.ts
// Qualifies discovered candidates against the ICP and emits the same lead_scoring_card
// wire shape the chat route / lead-generation.ts produce — so a promoted discovered_lead
// renders identically in the Data Hub / Review Queue (disruptive-ui-registry.js →
// renderLeadScoringCard). Batches candidates into one Anthropic call to keep run cost low.

import { backgroundCacheOnFor, systemForCall } from '../utils/prompt-cache';
import Anthropic from '@anthropic-ai/sdk';
import { OUTREACH_SUBJECT_RULES } from '../constants/outreach-subject';
import { outreachFirstEmailBlock } from '../config/outreach-offer';
import { parseModelJson, parseModelJsonArray } from '../utils/model-json';
import { adaptForModel, replyText } from '../config/model-options';
import { withRoleModel, type RoleModelChoice } from '../utils/assistant-model';
import {
    DISQUALIFIED_MAX_SCORE,
    EXCLUDED_MAX_SCORE,
    TOO_BIG_MAX_SCORE,
    EXCLUDE_PROFILE_DNC_RULE,
    EXCLUDE_PROFILE_RULE,
    PROSPECT_TYPES,
    PROSPECT_TYPE_RULE,
    SCORING_BANDS,
    icpBlock,
    isDisqualifyingProspectType,
    type ProspectType,
} from '../config/icp-profile';
import {
    SENDER_IDENTITY_RULE,
    senderIdentityBlock,
    type SenderIdentity,
} from '../config/sender-identity';
import { isForeignDomain, type SearchArea } from './discovery-search-area';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

/**
 * How the three prompts below refer to the business they are working for.
 *
 * ⚠️ This used to interpolate the ASSISTANT's name plus the platform's, and nothing else — see
 * src/config/sender-identity.ts, which is where the whole story of why approved drafts carried the
 * wrong sign-off lives. Only scoreCandidates writes prose a prospect reads, so only it carries the
 * full identity block and the rule; the other two just need to know whose profile they judge against.
 */
function senderPhrase(sender: SenderIdentity): string {
    const name = (sender.businessName || '').trim();
    return name ? `"${name}"` : 'the business that owns this workspace';
}
export const SCORING_MODEL = 'claude-haiku-5-5';

/**
 * How many times a blank batch may be halved and re-scored.
 *
 * ⚠️ Bounded because each level costs another model call per half, inside a worker slice that is
 * already the slowest thing in a run. Three levels takes a ten-candidate page down to batches of
 * one or two, which is where a token ceiling can no longer be the cause — past that, retrying is
 * paying to be told the same thing.
 */
const MAX_RESCORE_DEPTH = 3;

/**
 * Candidates per scoring call. A page is split into groups this size, scored side by side
 * (scoreCandidates). Three keeps one call — three verdicts and three outreach emails — near a third
 * of the 22–25s a ten-candidate call took on 2026-10-25.
 */
export const SCORE_GROUP_SIZE = 3;
/**
 * The most a page's scoring may take, all groups and retries included. The discovery worker is a
 * scheduled function that also searches and reads home pages in the same tick; past this, cards are
 * left unscored rather than the platform cutting the tick off with nothing saved.
 */
export const SCORE_BUDGET_MS = 15_000;
/** The shortest timeout worth giving a call, and the least budget left for a retry to start. */
const MIN_SCORE_CALL_MS = 4_000;

export interface ScoreCandidate {
    companyName: string;
    domain?: string | null;
    snippet?: string | null;
    sourceUrl?: string | null;
    signals?: Record<string, unknown> | null;
}

export interface LeadScoringCard {
    type: 'lead_scoring_card';
    leadName: string;
    score: number;
    rating: 'hot' | 'warm' | 'cold';
    reasons: string[];
    suggestedNextStep: string;
    outreachDraft: { to: string | null; subject: string; body: string } | null;
    /**
     * The exclusion-list entry this candidate matches, quoted from the profile — or null.
     *
     * ⚠️ Data, not a verdict the model enforces. See EXCLUDED_MAX_SCORE.
     */
    excludedBy: string | null;
    /**
     * The evidence that this company is far bigger than the businesses the sender sells to, in a
     * few words — or absent. ⚠️ Data, not a verdict the model enforces. See TOO_BIG_MAX_SCORE.
     */
    tooBig?: string | null;
    /** Hard block on emailing this lead at all — enforced by evaluateDoNotContact(). */
    doNotContact: boolean;
    doNotContactReason: string | null;
    /**
     * What the candidate IS, per the prospect-type gate — null on surfaces that do not ask for it
     * (the manual score_lead path) and on cards written before the gate existed.
     *
     * Kept on the card rather than thrown away after the clamp: "why is this fintech cold?" is a
     * question the Leads tab has to be able to answer without a re-run, and the reasons prose is
     * the model's, not ours. Lives in the `scoring_card` jsonb, so no migration.
     */
    prospectType?: ProspectType | null;
    /**
     * Where the candidate is, when that is somewhere OTHER than the area the search asked for —
     * "Ohio, United States" on a UK search — or null/absent when it is inside the area or the
     * evidence does not say.
     *
     * Set by the model from the snippet, or in code from a foreign country-code web address
     * (markOutsideArea). Like excludedBy, the model makes the judgement and code enforces it: a
     * card with this set is capped, cold, and never promoted to the Leads tab (discardReason).
     * Lives in the `scoring_card` jsonb, so no migration.
     */
    outsideArea?: string | null;
    /**
     * TRUE when the model never judged this candidate — the reply did not parse, or was cut off
     * before reaching it — and the card below is a placeholder, not a verdict.
     *
     * ⚠️ THE WHOLE POINT. A blank card is score 0, no reasons, no prospectType, and a rating that
     * falls through to 'cold'. That is indistinguishable from a lead the scorer looked at and
     * rejected, so 132 of one tenant's 500 leads (26%) sat in the Leads tab as verdicts nobody had
     * made. An unscored lead is not a cold lead, and every surface that reads a rating has to be
     * able to tell.
     *
     * Lives in the `scoring_card` jsonb, so no migration.
     */
    scoringFailed?: boolean;
}

export interface ScoreResult {
    cards: LeadScoringCard[];   // aligned by index to the input candidates
    inputTokens: number;
    outputTokens: number;
    /** Of the input, how much was read from / written to the prompt cache (prompt-cache.ts). For usage logging. */
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    /** The model that answered — the Lead Generator's chosen one, or SCORING_MODEL. For usage logging. */
    model: string;
}

function str(v: unknown, max = 300): string | null {
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;
}


/**
 * Did the model actually judge this candidate, or is this the fallback shape?
 *
 * Keyed on the ABSENCE of everything a real verdict carries, rather than on score 0 alone: a
 * genuine 0 is possible in principle, and a lead the scorer rejected always says why. Requiring
 * all three (no reasons, no prospect type, no score) is what keeps a real cold verdict out.
 */
export function isBlankCard(card: LeadScoringCard): boolean {
    return card.score === 0
        && card.reasons.length === 0
        && !card.prospectType
        && !card.excludedBy
        && !card.outsideArea
        && !card.doNotContact;
}

/**
 * The card an unscored candidate carries into the Leads tab.
 *
 * ⚠️ It is PROMOTED, not dropped. "Never promote an unscored lead as cold" does not mean hide it —
 * a lead quietly withheld is the same silence in a different place, and the user cannot act on
 * what they cannot see. It goes in saying plainly that nothing has judged it.
 *
 * ⚠️ `rating` stays 'cold' on the CARD because the type's union has no room for absence, but the
 * worker writes NULL to `discovered_leads.rating` for these — see the promote path. Unrated is an
 * existing, supported state; cold is a verdict.
 */
export function unscoredCard(companyName: string): LeadScoringCard {
    return {
        ...normaliseLeadCard(undefined, companyName),
        scoringFailed: true,
        reasons: ['This company could not be scored automatically — the scoring step did not return a verdict for it. It has NOT been judged a poor fit. Run the search again to score it.'],
        suggestedNextStep: 'Run the search again so this company can be scored.',
    };
}

/** Coerce whatever the LLM returned into a safe lead_scoring_card. */
export function normaliseLeadCard(raw: unknown, fallbackName: string): LeadScoringCard {
    const ui = (raw && typeof raw === 'object') ? raw as Record<string, unknown> : {};
    const claimed = Math.max(0, Math.min(100, Math.round(Number(ui.score)) || 0));

    // ── The prospect-type gate, enforced ─────────────────────────────────────
    // An UNRECOGNISED or absent prospectType must never clamp. The manual score_lead path and
    // every card written before the gate existed have no such field, and the filter this belongs
    // to is explicitly biased towards false negatives: letting a supplier through costs one
    // triage slot, silently freezing a real customer at 10 costs a customer and looks like a
    // scoring opinion rather than a bug.
    const disqualifiedAs = isDisqualifyingProspectType(ui.prospectType) ? ui.prospectType : null;
    const prospectType: ProspectType | null =
        disqualifiedAs ?? (ui.prospectType === 'target_business' ? 'target_business' : null);

    // `let`, because the exclusion gate below can lower both after the fact.
    let score = disqualifiedAs ? Math.min(claimed, DISQUALIFIED_MAX_SCORE) : claimed;
    let rating: LeadScoringCard['rating'] =
        disqualifiedAs ? 'cold'
        : ui.rating === 'hot' || ui.rating === 'warm' || ui.rating === 'cold' ? ui.rating
        : score >= 70 ? 'hot' : score >= 40 ? 'warm' : 'cold';

    const reasons = Array.isArray(ui.reasons)
        ? ui.reasons.filter((r) => typeof r === 'string').slice(0, 6).map((r) => String(r).slice(0, 300))
        : [];
    // Only when the clamp actually contradicted the model. A candidate it classified AND scored as
    // a supplier has already explained itself in its own reasons; duplicating that adds noise. A
    // 76 clamped to 10 has not, and the gap is the whole story.
    if (disqualifiedAs && claimed > score) {
        reasons.unshift(`Scored ${claimed} on profile fit, but classified "${disqualifiedAs}" — not a business we can sell to, so capped at ${DISQUALIFIED_MAX_SCORE}.`);
        reasons.length = Math.min(reasons.length, 6);
    }

    // ── The exclusion gate ───────────────────────────────────────────────────
    // Applied in code for the same reason the prospect-type gate is: asking the scorer to both
    // decide the rule applies AND act on it let it do only the first. Four US schools were rated
    // hot and warm against an ICP excluding "companies outside of the UK", each having named the
    // state in its own reasons. The model still makes the judgement — it is the only thing here
    // that can read a snippet — but it no longer gets to make it and then ignore it.
    const excludedBy = str(ui.excludedBy, 200);
    if (excludedBy && score > EXCLUDED_MAX_SCORE) {
        reasons.unshift(`Scored ${score} on profile fit, but matches the exclusion "${excludedBy}", so capped at ${EXCLUDED_MAX_SCORE}.`);
        reasons.length = Math.min(reasons.length, 6);
        score = EXCLUDED_MAX_SCORE;
        rating = 'cold';
    }

    // ── The location gate ────────────────────────────────────────────────────
    // Same shape as the exclusion gate above, for the same reason: the model reads the snippet and
    // says where the company is; code decides what that means. A search for UK businesses that
    // returns a US one has not found a weak lead, it has found no lead.
    const outsideArea = str(ui.outsideArea, 200);
    if (outsideArea) {
        if (score > EXCLUDED_MAX_SCORE) {
            reasons.unshift(`Scored ${score} on profile fit, but is based in ${outsideArea} — outside the area this search asked for — so capped at ${EXCLUDED_MAX_SCORE}.`);
            reasons.length = Math.min(reasons.length, 6);
            score = EXCLUDED_MAX_SCORE;
        }
        rating = 'cold';
    }

    // ── The size gate ────────────────────────────────────────────────────────
    // Same shape again: the model reads the evidence and says the company is far too big for what
    // the sender sells; code decides what that means. Only the re-scorer asks for it (it is the
    // only pass with evidence beyond a snippet).
    const tooBig = str(ui.tooBig, 200);
    if (tooBig) {
        if (score > TOO_BIG_MAX_SCORE) {
            reasons.unshift(`Scored ${score} on profile fit, but looks far bigger than the businesses you sell to (${tooBig}), so capped at ${TOO_BIG_MAX_SCORE}.`);
            reasons.length = Math.min(reasons.length, 6);
            score = TOO_BIG_MAX_SCORE;
        }
        rating = 'cold';
    }

    let outreachDraft: LeadScoringCard['outreachDraft'] = null;
    if (ui.outreachDraft && typeof ui.outreachDraft === 'object') {
        const d = ui.outreachDraft as Record<string, unknown>;
        if (str(d.body)) outreachDraft = { to: str(d.to, 200), subject: str(d.subject, 300) ?? '', body: String(d.body).slice(0, 4000) };
    }
    // A do-not-contact verdict must survive normalisation or the gate downstream never fires — it
    // reads this card, not the raw model output. Only `true` counts: an absent field means the
    // scoring pass predates the flag, and evaluateDoNotContact() falls back to the prose instead.
    const doNotContact = ui.doNotContact === true;
    return {
        type: 'lead_scoring_card',
        leadName: str(ui.leadName, 300) ?? fallbackName,
        score,
        rating,
        reasons,
        suggestedNextStep: str(ui.suggestedNextStep, 500) ?? '',
        // A disqualified candidate drops its draft as well as its score. Note it is NOT promoted to
        // doNotContact: that flag means sending would be WRONG (a competitor, our own staff, an
        // opt-out), and a fulfilment provider is merely a bad prospect. Conflating "not worth
        // emailing" with "must never be emailed" would quietly poison the do-not-contact gate.
        // An excluded candidate loses its draft too: a polished email to a market the business
        // cannot serve is worse than no email, because it reads as ready to send.
        outreachDraft: (doNotContact || disqualifiedAs || excludedBy || outsideArea || tooBig) ? null : outreachDraft,
        doNotContact,
        doNotContactReason: doNotContact ? str(ui.doNotContactReason, 300) : null,
        prospectType,
        excludedBy,
        ...(outsideArea ? { outsideArea } : {}),
        ...(tooBig ? { tooBig } : {}),
    };
}

/**
 * Mark a card as outside the search's area, for a candidate whose DOMAIN already settles it
 * (a .com.au on a UK search) — no model judgement needed, and none overrides it.
 *
 * Also replaces an unscored placeholder: "could not be scored" is no longer true once we know the
 * company is in the wrong country, and that is the more useful thing for the card to say.
 */
export function markOutsideArea(card: LeadScoringCard, where: string): LeadScoringCard {
    const { scoringFailed, ...rest } = card;
    const prior = scoringFailed ? [] : card.reasons;
    return {
        ...rest,
        score: Math.min(card.score, EXCLUDED_MAX_SCORE),
        rating: 'cold',
        outreachDraft: null,
        outsideArea: where,
        reasons: [`Its web address places it in ${where}, outside the area this search asked for.`, ...prior].slice(0, 6),
        suggestedNextStep: scoringFailed ? '' : card.suggestedNextStep,
    };
}

/**
 * Why a scored candidate must NOT become a lead, or null when it should.
 *
 * ⚠️ Narrow on purpose. A real business that fits poorly is still a lead — cold, but the user's to
 * judge, and hiding it would be the scorer overruling them. What this catches is the two cases
 * where there is no lead to judge: the candidate is not a business we could sell to at all (a
 * blog post, a directory, a publisher, a supplier — the prospect-type gate), or it is a business
 * somewhere the search did not ask for. Those were landing in the Leads tab as cold rows, which is
 * how "the Lead Generator returns blog posts" and "UK search, US leads" reached a customer.
 *
 * An unscored card (scoringFailed) is never discarded: nothing has judged it, and withholding it
 * would be a verdict nobody made.
 */
export function discardReason(card: LeadScoringCard): string | null {
    if (card.scoringFailed) return null;
    if (isDisqualifyingProspectType(card.prospectType)) return `not a business we can sell to (${card.prospectType})`;
    if (card.outsideArea) return `outside the search area (${card.outsideArea})`;
    return null;
}

/** What the scorer is told about the search a batch of candidates came from. */
export interface ScoringSearchContext {
    /** The saved search, in the user's own words. */
    idea: string;
    /** The country it names, when it names exactly one (resolveSearchArea). */
    area: SearchArea | null;
}

/**
 * The prompt block that gives the scorer the search's location.
 *
 * ⚠️ Before this, the scorer saw only the profile — industries, headcount, exclusions — and never
 * the search. A location typed into the search reached the query generator and then vanished, so
 * a US company scored against a UK search was judged on fit alone and came back warm.
 */
export function searchAreaBlock(ctx: ScoringSearchContext | null): string {
    if (!ctx || !ctx.idea.trim()) return '';
    const where = ctx.area ? `\nThe search is for businesses in ${ctx.area.countryName}.` : '';
    return `THE SEARCH THESE CANDIDATES CAME FROM:
"${ctx.idea.trim().slice(0, 600)}"${where}

LOCATION GATE — answer it as "outsideArea". If the search names a place (a country, region, county or city), decide whether the public info shows this candidate is based or operating SOMEWHERE ELSE: another country, a US state, a town outside the area. If so, return where it is ("Ohio, United States", "Sydney, Australia"); otherwise null. Use only evidence in the name, snippet or domain — a country-code domain such as .com.au or .ca counts. With no evidence either way, return null: never guess, and never treat a .com domain as foreign. If the search names no place, always return null. A candidate outside the area cannot score above ${EXCLUDED_MAX_SCORE}, and gets no outreachDraft.`;
}


/**
 * Re-apply the prospect-type gate to a card that has already been scored.
 *
 * Deliberately routed back through normaliseLeadCard rather than reimplementing the clamp: there
 * must be exactly one place that decides what a disqualified card looks like, or a backfill and a
 * live run will eventually disagree about the same lead. Idempotent — a card that has already been
 * clamped passes through unchanged, so a re-run after a partial failure is safe.
 */
export function applyProspectType(card: LeadScoringCard, prospectType: ProspectType | null): LeadScoringCard {
    return normaliseLeadCard({ ...card, prospectType }, card.leadName);
}

export interface ProspectClassification {
    /** null when the model returned nothing usable for this candidate — the caller must not clamp. */
    prospectType: ProspectType | null;
    rationale: string | null;
}

export interface ClassifyResult {
    results: ProspectClassification[];   // aligned by index to the input candidates
    inputTokens: number;
    outputTokens: number;
}

/**
 * Shout when a batched reply was cut off by the token ceiling rather than finished.
 *
 * ⚠️ THE FAILURE THIS MAKES VISIBLE. `parseModelJsonArray` returns null rather than a partial
 * list, by design — a half-parsed array would desync the cards from the candidates. So a reply
 * truncated at max_tokens yields `parsed = []`, every candidate gets `normaliseLeadCard(undefined)`
 * — score 0, no reasons, no prospectType, and a rating that falls through to 'cold' — and NOTHING
 * anywhere says so. The `catch` below only sees transport errors; a truncation is a successful
 * response. Measured on a prod tenant 2026-08-25: 132 of 500 leads (26%) were filed as untyped
 * cold blanks this way, having been searched for and paid to score. Every one scored exactly 0,
 * 131 of 132 carried no reasons, and not one untyped lead in the workspace was rated anything but
 * cold — which is the signature of the blank card, not of a verdict.
 *
 * Same lesson process-content-jobs.ts already learned: when a reply will not parse, the answer is
 * usually the token ceiling, so say the stop reason out loud.
 */
function warnIfTruncated(where: string, stopReason: string | null, expected: number, got: number): void {
    if (stopReason === 'max_tokens') {
        console.error(`[discovery-scoring] ${where}: reply hit the token ceiling with ${expected} candidate(s) — the array never closed, so ALL ${expected} fall back to blank cards. Raise max_tokens or send a smaller batch.`);
    } else if (got === 0 && expected > 0) {
        console.error(`[discovery-scoring] ${where}: nothing parsed from the reply for ${expected} candidate(s) (stop_reason: ${stopReason ?? 'unknown'}) — all fall back to blank cards.`);
    } else if (got < expected) {
        console.error(`[discovery-scoring] ${where}: parsed ${got} of ${expected} candidate(s) (stop_reason: ${stopReason ?? 'unknown'}) — the remainder fall back to blank cards.`);
    }
}

/**
 * Classify candidates WITHOUT scoring them — the gate on its own.
 *
 * Exists for retro-fitting the gate to leads that were scored before it existed. A full re-score
 * would re-roll every number in the batch, so a lead could move from cold to hot for reasons that
 * have nothing to do with the gate, and the operator reading the diff could not tell which changes
 * were the fix and which were the model's nondeterminism. This pass can only ever demote.
 *
 * Never throws: a failed call yields nulls, and a null must leave its card alone.
 */
export async function classifyProspects(
    candidates: ScoreCandidate[],
    icp: Record<string, unknown>,
    sender: SenderIdentity,
    /** The Lead Generator role's model (loadRoleModel). Null = SCORING_MODEL. */
    modelChoice: RoleModelChoice | null = null,
): Promise<ClassifyResult> {
    const empty = candidates.map(() => ({ prospectType: null, rationale: null }));
    if (candidates.length === 0) return { results: [], inputTokens: 0, outputTokens: 0 };

    const system =
`You classify companies discovered on the public web for ${senderPhrase(sender)}. Decide only what each candidate IS. Do not score or rank them.

${PROSPECT_TYPE_RULE}

⚠️ This pass returns the CLASSIFICATION ONLY. Ignore the sentence above about scores and ratings — those are applied downstream from your answer. Return no score.

Ideal customer profile (from setup):
${icpBlock(icp)}

Return STRICT JSON only (no markdown): an array with ONE object per candidate, in the SAME ORDER as given:
[
  { "index": <the index given>, "prospectType": "target_business" | "supplier_to_target" | "aggregator" | "media" | "content_page" | "platform", "rationale": "<one short sentence>" }
]`;

    const compact = candidates.map((c, i) => ({
        index: i,
        companyName: c.companyName,
        domain: c.domain ?? null,
        publicSnippet: (c.snippet ?? '').slice(0, 500),
    }));

    let inputTokens = 0;
    let outputTokens = 0;
    let parsed: unknown[] = [];

    try {
        // temperature below is dropped by adaptForModel for a model that takes no sampling settings.
        const { resp } = await withRoleModel(modelChoice, SCORING_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            // Classification-only replies are short — one enum and a sentence per candidate — but
            // this is still a BATCH, and a truncation here silently returns null for every row in
            // it. Cheap headroom against the same failure scoreCandidates suffered.
            max_tokens: 4096,
            // Low variance on purpose, unlike scoreCandidates: this is a closed-vocabulary
            // classification, not a judgement with a range of defensible answers.
            //
            // ⚠️ temperature 0 is NOT determinism, and it was measured here rather than assumed —
            // nationalgeographic.org still came back "media" on one staging run and
            // "target_business" on the very next identical one. Anything that needs the same answer
            // twice must persist the FIRST answer, not re-ask; that is why the backfill applies from
            // a saved plan instead of re-classifying (scripts/rescore-lead-prospect-type.ts).
            temperature: 0,
            system,
            messages: [{ role: 'user', content: `Classify these ${candidates.length} candidates:\n${JSON.stringify(compact)}` }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming) }), { requestPath: true, label: 'classifyProspects' });
        inputTokens = resp.usage.input_tokens;
        outputTokens = resp.usage.output_tokens;
        const raw = replyText(resp.content);
        const p = parseModelJsonArray(raw);
        if (Array.isArray(p)) parsed = p;
        warnIfTruncated('classifyProspects', resp.stop_reason ?? null, candidates.length, parsed.length);
    } catch (err) {
        console.error('[discovery-scoring] classification failed:', err);
        return { results: empty, inputTokens, outputTokens };
    }

    // Keyed on the echoed `index`, with position as the fallback. scoreCandidates aligns purely by
    // position because a desync there costs one run; this pass writes over stored prod cards, where
    // a one-off shift would stamp treyd.io's verdict onto the lead that happened to follow it.
    const results = candidates.map((_, i) => {
        const byIndex = parsed.find((r) => r && typeof r === 'object' && (r as Record<string, unknown>).index === i);
        const row = (byIndex ?? parsed[i]) as Record<string, unknown> | undefined;
        const value = row?.prospectType;
        const prospectType = typeof value === 'string' && (PROSPECT_TYPES as readonly string[]).includes(value)
            ? value as ProspectType
            : null;
        return { prospectType, rationale: str(row?.rationale, 300) };
    });

    return { results, inputTokens, outputTokens };
}

/**
 * Score a batch of discovered candidates in one call. Returns cards aligned by index;
 * a missing/garbled entry falls back to a cold card so the arrays never desync.
 * Never throws — on failure every candidate gets a neutral cold card.
 */
export async function scoreCandidates(
    candidates: ScoreCandidate[],
    icp: Record<string, unknown>,
    sender: SenderIdentity,
    /**
     * The user's Rules for this assistant (Profile ▸ Rules — loadAssistantRulesBlock). Applied to the
     * OUTREACH EMAILS only, never to the scores: before 2026-10-09 the Lead Generator's Rules tab said
     * rules "won't change what it does", and a rule like "never mention pricing in a first email"
     * reached nothing. Null = none.
     */
    rulesBlock: string | null = null,
    /**
     * The search these candidates came from, and the country it names. Null = no location gate,
     * which is how every call behaved before 2026-10-18.
     */
    searchContext: ScoringSearchContext | null = null,
    /**
     * The Lead Generator role's model (Admin ▸ Assistants ▸ Model & rules — loadRoleModel), since
     * this call writes most of its outreach emails. Null = SCORING_MODEL, exactly as before.
     */
    modelChoice: RoleModelChoice | null = null,
    /** Recursion depth for the blank-card retry below. Callers never pass this. */
    depth = 0,
    /** True for one group of a split page (below). Callers never pass this. */
    grouped = false,
    /** When the whole page's scoring must be done by (ms since epoch); 0 = starts now. Callers never pass this. */
    endsAt = 0,
): Promise<ScoreResult> {
    if (candidates.length === 0) return { cards: [], inputTokens: 0, outputTokens: 0, model: SCORING_MODEL };
    if (!endsAt) endsAt = Date.now() + SCORE_BUDGET_MS;

    // ── A PAGE IS SCORED IN SMALL GROUPS, ALL AT ONCE ───────────────────────────────────────────
    //
    // ⚠️ One call for a whole page (up to ten candidates, each with a full outreach email) took
    // 22–25s on Haiku 4.5 and Opus 5.5 alike (measured 2026-10-25), inside a scheduled worker that
    // also searches and reads home pages in the same tick. Groups of SCORE_GROUP_SIZE run side by
    // side, so the tick waits for one small call instead of one long one. Each candidate is judged
    // on its own against the profile, so splitting changes no verdict; it does repeat the system
    // prompt per group, which costs some input tokens.
    if (depth === 0 && !grouped && candidates.length > SCORE_GROUP_SIZE) {
        const groups: ScoreCandidate[][] = [];
        for (let i = 0; i < candidates.length; i += SCORE_GROUP_SIZE) groups.push(candidates.slice(i, i + SCORE_GROUP_SIZE));
        const parts = await Promise.all(groups.map((g) => scoreCandidates(g, icp, sender, rulesBlock, searchContext, modelChoice, 0, true, endsAt)));
        return {
            cards: parts.flatMap((p) => p.cards),
            inputTokens: parts.reduce((n, p) => n + p.inputTokens, 0),
            outputTokens: parts.reduce((n, p) => n + p.outputTokens, 0),
            cacheReadTokens: parts.reduce((n, p) => n + (p.cacheReadTokens ?? 0), 0),
            cacheWriteTokens: parts.reduce((n, p) => n + (p.cacheWriteTokens ?? 0), 0),
            // The chosen model unless every group fell back to the default.
            model: parts.find((p) => p.model !== SCORING_MODEL)?.model ?? SCORING_MODEL,
        };
    }

    const areaBlock = searchAreaBlock(searchContext);
    const system =
`You qualify OUTBOUND leads discovered on the public web for ${senderPhrase(sender)}, and write the outreach email for the ones worth contacting. Score each candidate below against the ideal customer profile — strong fit + buying intent scores high; poor fit or no intent scores low. Your reasons must name which profile criteria each candidate met or missed. Only the public info provided is known — do not invent facts about a company.

WHO THE EMAIL IS FROM:
${senderIdentityBlock(sender)}

${SENDER_IDENTITY_RULE}

${PROSPECT_TYPE_RULE}

Ideal customer profile (from setup):
${icpBlock(icp)}

${EXCLUDE_PROFILE_RULE} ${EXCLUDE_PROFILE_DNC_RULE}
${areaBlock ? `\n${areaBlock}\n` : ''}
${SCORING_BANDS}

Return STRICT JSON only (no markdown): an array with ONE object per candidate, in the SAME ORDER as given:
[
  {
    "leadName": "<company name>",
    "prospectType": "target_business" | "supplier_to_target" | "aggregator" | "media" | "content_page" | "platform",
    "score": <0-100>,
    "rating": "hot" | "warm" | "cold",
    "reasons": ["<reason tied to a profile criterion>", ...],
    "suggestedNextStep": "<one concrete next action>",
    "outreachDraft": { "to": null, "subject": "<subject>", "body": "<UNDER 75 WORDS, following the FIRST-EMAIL RULES: personalised outreach in the sales tone>" } | null,
    "excludedBy": "<the exclusion-list entry this matches, quoted from the profile>" | null,${areaBlock ? `
    "outsideArea": "<where it is, when outside the search's area>" | null,` : ''}
    "doNotContact": <true|false>,
    "doNotContactReason": "<short reason, or null>"
  }
]
Write an outreachDraft for hot/warm leads; use null for cold leads.

Set "doNotContact": true when this candidate must not be emailed AT ALL — an internal or test account,
our own staff or domain, a competitor, an existing customer, or anyone who has asked not to be
contacted. This is stronger than a low score: a cold lead is a poor prospect we may still contact,
whereas doNotContact means sending would be wrong. When it is true, set outreachDraft to null.

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(sender.outreachOffer)}`;

    const compact = candidates.map((c, i) => ({
        index: i,
        companyName: c.companyName,
        domain: c.domain ?? null,
        publicSnippet: (c.snippet ?? '').slice(0, 500),
        signals: c.signals ?? {},
    }));

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let parsed: unknown[] = [];
    let usedModel = SCORING_MODEL;
    // The same instructions for every group and page of a search (the business, its profile, its rules; the
    // candidates are in the user message), so with the switch on they are read from the cache (prompt-cache.ts).
    const cacheOn = await backgroundCacheOnFor('lead_scoring');

    try {
        // requestPath: the discovery worker is a scheduled function with a short limit, so thinking
        // is held at 'low' whatever the role's setting.
        const { resp, model } = await withRoleModel(modelChoice, SCORING_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            // ⚠️ THIS CEILING IS SIZED FOR THE OUTREACH DRAFTS, NOT THE VERDICTS. Every object in
            // the array carries a complete personalised email — body, subject, reasons, next step
            // — so a candidate costs 250-400 output tokens, and the old 2048 completed five or six
            // of them before the array was cut off mid-string. A SERP page inserts up to ten.
            // Nothing detected it (see warnIfTruncated), so those pages filed every candidate as a
            // blank cold card: 132 of one prod tenant's 500 leads, 2026-08-25.
            //
            // Output is billed on tokens PRODUCED, not on the ceiling, so the headroom is free.
            // The structural fix is to stop asking for an email for leads that have not been
            // scored yet — until then, the ceiling must clear a full batch with room to spare.
            max_tokens: 8192,
            system: systemForCall(rulesBlock
                ? `${system}\n\nRULES FOR THE OUTREACH EMAILS — the business's own rules for this assistant. Follow every one in each outreachDraft. They never change a score.\n${rulesBlock}`
                : system, cacheOn),
            messages: [{ role: 'user', content: `Score these ${candidates.length} candidates:\n${JSON.stringify(compact)}` }],
            // Whatever is left of the page's budget, and no SDK retries: a call that runs over ends
            // here as unscored cards (handled below) instead of the platform killing the whole tick.
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: Math.max(MIN_SCORE_CALL_MS, endsAt - Date.now()), maxRetries: 0 }) }), { requestPath: true, label: 'discovery-scoring' });
        usedModel = model;
        inputTokens = resp.usage.input_tokens;
        outputTokens = resp.usage.output_tokens;
        cacheReadTokens = resp.usage.cache_read_input_tokens ?? 0;
        cacheWriteTokens = resp.usage.cache_creation_input_tokens ?? 0;
        const raw = replyText(resp.content);
        const p = parseModelJsonArray(raw);
        if (Array.isArray(p)) parsed = p;
        warnIfTruncated('scoreCandidates', resp.stop_reason ?? null, candidates.length, parsed.length);
    } catch (err) {
        console.error('[discovery-scoring] scoring failed:', err);
    }

    const cards = candidates.map((c, i) => normaliseLeadCard(parsed[i], c.companyName));

    // ── RETRY THE ONES THAT CAME BACK BLANK ─────────────────────────────────────────────────────
    //
    // ⚠️ A raised ceiling makes truncation unlikely, not impossible. A longer prompt, a bigger
    // page, or a model that writes more per lead all bring it back, and the failure is SILENT —
    // `parseModelJsonArray` returns null rather than a partial list (correctly), so one cut-off
    // reply blanks every candidate in the batch at once. That cost one tenant 26% of its leads.
    //
    // Halving is the whole mechanism: the batch that failed is retried as two smaller batches, so
    // the retry cannot fail the same way — the identical prompt over fewer candidates needs
    // strictly fewer output tokens. Recursion bottoms out at a single candidate, which is the
    // smallest request this prompt can make; if THAT still comes back blank the cause is not the
    // ceiling and no further splitting will help.
    const blanks = cards.map((c, i) => ({ c, i })).filter(({ c }) => isBlankCard(c));
    // Only while the page's budget leaves room for another call — past it, they stay unscored.
    if (blanks.length > 0 && candidates.length > 1 && depth < MAX_RESCORE_DEPTH && endsAt - Date.now() > MIN_SCORE_CALL_MS) {
        console.warn(`[discovery-scoring] ${blanks.length}/${candidates.length} came back blank — re-scoring in smaller batches (depth ${depth + 1}/${MAX_RESCORE_DEPTH})`);
        const half = Math.ceil(blanks.length / 2);
        for (const group of [blanks.slice(0, half), blanks.slice(half)]) {
            if (group.length === 0) continue;
            const retry = await scoreCandidates(group.map(({ i }) => candidates[i]), icp, sender, rulesBlock, searchContext, modelChoice, depth + 1, true, endsAt);
            inputTokens += retry.inputTokens;
            outputTokens += retry.outputTokens;
            cacheReadTokens += retry.cacheReadTokens ?? 0;
            cacheWriteTokens += retry.cacheWriteTokens ?? 0;
            group.forEach(({ i }, k) => { cards[i] = retry.cards[k]; });
        }
    }

    // Whatever is STILL blank was never judged. Say so on the card rather than letting a
    // placeholder pass for a cold verdict.
    for (let i = 0; i < cards.length; i++) {
        if (isBlankCard(cards[i])) cards[i] = unscoredCard(candidates[i].companyName);
    }

    // A foreign country-code domain settles location without the model. Applied last, and only at
    // the top level, so it also covers a card the model left blank or did not mark.
    if (depth === 0 && searchContext?.area) {
        for (let i = 0; i < cards.length; i++) {
            const where = isForeignDomain(candidates[i].domain, searchContext.area);
            if (where && !cards[i].outsideArea) cards[i] = markOutsideArea(cards[i], where);
        }
    }

    return { cards, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, model: usedModel };
}

// ────────────────────────────────────────────────────────────────────────────
// RE-SCORING ON NEW EVIDENCE
// ────────────────────────────────────────────────────────────────────────────
//
// The interpretation half of deep enrichment. src/lib/lead-intel.ts gathers evidence without a
// model; this reads that evidence and decides what it means for a lead we have already scored.
//
// ── Why re-scoring had to exist ─────────────────────────────────────────────
// Nothing in this product could move a lead's TEMPERATURE. A company scored 42 from one thin SERP
// snippet stayed 42 for the life of the account, however much changed — enrichment only ever
// changed whether we had an address for it. So "convert the lead from cold to warm" was not a
// thing the system could do, in either direction: a lead that had visibly stopped trading held its
// hot rating just as stubbornly.
//
// ── The two rules that make it safe ─────────────────────────────────────────
//  1. IT MAY ONLY REASON FROM THE EVIDENCE SUPPLIED. The model gets headlines, dates, URLs and the
//     text of the company's own pages, and is told outright that its own recollection of the
//     company is not admissible. It has one job it cannot do without evidence: justify a change.
//  2. EVERY PERSON IT RETURNS IS VERIFIED AGAINST THE SOURCE TEXT. A returned name that does not
//     appear verbatim in the pages it was given is dropped by the caller
//     (`nameAppearsInSources`). This is the same hard rule discovery-enrich.ts applies to
//     addresses, and it matters more here: an invented address emails the wrong stranger, an
//     invented managing director puts a fabricated person in front of a real one.

export interface IntelForScoring {
    evidence: Array<{ kind: string; title: string; url: string; snippet: string; date: string | null }>;
    peopleSources: Array<{ url: string; text: string }>;
    fingerprint: { platforms: string[]; hasCareersPage: boolean };
}

export interface DecisionMaker {
    name: string;
    /** Their role as printed on the page, or null when the page named them without one. */
    title: string | null;
    /** The page they were found on — provenance, and what the verification ran against. */
    sourceUrl: string;
}

export interface InterpretedSignal {
    /** One short sentence, in the model's words, about what this evidence means commercially. */
    summary: string;
    /** The evidence URL it came from. Never null — a signal with no source is not shown. */
    url: string;
    /** Does this make them MORE likely to buy, less, or is it context? */
    direction: 'positive' | 'negative' | 'neutral';
}

export interface RescoreResult {
    /** null when the call failed or produced nothing usable — the caller must leave the lead alone. */
    card: LeadScoringCard | null;
    signals: InterpretedSignal[];
    people: DecisionMaker[];
    /** Concrete things the outreach could open with, each tied to something we can point at. */
    hooks: string[];
    /**
     * The model's timing score (0-100) and its one reason to contact them now, AS RETURNED —
     * unverified. The caller runs them through lead-why-now.ts resolveWhyNow / clampTiming, which
     * hold the evidence and drop anything that does not point at a dated piece of it.
     */
    timing: unknown;
    whyNow: unknown;
    inputTokens: number;
    outputTokens: number;
    /** The model that answered, for usage logging. */
    model: string;
}

const EMPTY_RESCORE: RescoreResult = {
    card: null, signals: [], people: [], hooks: [], timing: null, whyNow: null, inputTokens: 0, outputTokens: 0, model: SCORING_MODEL,
};

/**
 * Re-read one lead in the light of newly gathered evidence.
 *
 * ⚠️ NEVER THROWS, and returns `card: null` rather than a guess on any failure. A lead whose
 * re-score failed must keep the score it had: silently rewriting a rating from a failed parse is
 * worse than not re-scoring at all, because the number looks just as authoritative afterwards.
 *
 * ⚠️ The do-not-contact verdict on the existing card is NOT re-litigated here. It is carried
 * forward untouched by the caller. A model re-reading cheerful press coverage about a company we
 * have flagged as a competitor or an opt-out must not be able to talk itself into clearing that
 * flag; the only path out is the audited `override_do_not_contact` action.
 */
/**
 * A re-score may only RAISE a lead's score on dated evidence.
 *
 * The prompt has always said undated pages must not move a score, and that was not enough:
 * smythson.com went 35 → 37 on "a mild product-launch signal" from collaboration pages, in a card
 * whose very next reason said those pages were undated. So the rule is enforced here, on data the
 * model cannot talk its way around: a rise needs at least one POSITIVE signal pointing at an
 * evidence item that carries a date. Otherwise the score and rating stay where they were. Falls
 * are never held — evidence that a lead is a worse fit counts with or without a date — and nor is
 * the first score of a lead that was never scored (`current.scoringFailed`).
 */
export function holdRiseWithoutDatedEvidence(
    card: LeadScoringCard,
    current: Pick<LeadScoringCard, 'score' | 'rating' | 'scoringFailed'>,
    signals: InterpretedSignal[],
    evidence: Array<{ url: string; date: string | null }>,
): LeadScoringCard {
    // ⚠️ A lead that was never scored has no score to hold it at. Its 0 is "nothing has judged
    // this", not a verdict, and research is how it gets its first real score — holding it would
    // file an unscored lead as cold, which unscoredCard() exists to prevent.
    if (current.scoringFailed) return card;
    if (card.score <= current.score) return card;
    const dated = new Set(evidence.filter((e) => typeof e.date === 'string' && e.date.trim()).map((e) => e.url));
    if (signals.some((s) => s.direction === 'positive' && dated.has(s.url))) return card;
    const reasons = [
        `Would have risen to ${card.score}, but nothing found carries a date, so it stays at ${current.score}.`,
        ...card.reasons,
    ].slice(0, 6);
    return {
        ...card,
        score: current.score,
        rating: current.rating,
        reasons,
        // A held lead keeps its old rating; a cold one gets no drafted email.
        outreachDraft: current.rating === 'cold' ? null : card.outreachDraft,
    };
}

export async function rescoreWithIntel(
    current: LeadScoringCard,
    intel: IntelForScoring,
    icp: Record<string, unknown>,
    sender: SenderIdentity,
    /** `modelChoice`: the Lead Generator role's model (it rewrites the outreach draft). Null = SCORING_MODEL. */
    opts: { domain?: string | null; modelChoice?: RoleModelChoice | null } = {},
): Promise<RescoreResult> {
    const hasEvidence = intel.evidence.length > 0
        || intel.peopleSources.length > 0
        || intel.fingerprint.platforms.length > 0
        || intel.fingerprint.hasCareersPage;
    if (!hasEvidence) return EMPTY_RESCORE;

    const system =
`You are re-reading ONE lead for ${senderPhrase(sender)}. This company was scored ${current.score}/100 (${current.rating}) some time ago, from a single search-result snippet. Since then we have gathered real evidence about them. Decide what that evidence changes.

⚠️ EVIDENCE ONLY. Reason exclusively from the EVIDENCE block in the user message. You may know nothing else about this company, and anything you believe you remember about it is INADMISSIBLE — say nothing that the supplied evidence does not support. If the evidence is thin, the correct answer is a small change or none.

⚠️ NAMED PEOPLE. You may only list a person whose name appears, spelled exactly that way, in the "teamPages" text supplied. Never infer a name from a company name, an email address, or a role that a company of this type usually has. Never invent an email address for anyone. If the team pages name nobody, return an empty list — that is a normal and useful answer.

WHAT MOVES A SCORE:
- UP: recent evidence they are growing or spending — funding, acquisitions, hiring, new sites or locations, product launches, awards, expansion. Recency matters: a funding round dated this year is a buying signal, one from years ago is history.
- DOWN: evidence they are a poor fit after all, are contracting, have closed, or were misidentified — including evidence they are the wrong KIND of organisation (a supplier, an aggregator, a directory, a news site) rather than a business we can sell to.
- NOT AT ALL: marketing copy, boilerplate, undated pages, or anything that is merely evidence the company exists. A website is not a buying signal. A score only goes UP on evidence that carries a date ("published"); without one, the score cannot rise.

SIZE ("tooBig"): set it only when BOTH are true — (1) the profile above or WHO THE EMAIL IS FROM makes clear the sender sells to small or owner-run businesses, or names a size this company is far beyond; and (2) the EVIDENCE shows this company is far larger: a stated headcount, many shops or offices, an investor or group owner, a large corporate team. Give that evidence in a few words, e.g. "owned by an investment firm; 40 shops". Otherwise null. Size you remember rather than read is inadmissible.

FIT AND TIMING ARE TWO DIFFERENT QUESTIONS. "score" is how well they FIT the profile. "timing" is how strong the reason is to contact them NOW, separately:
- timing 70-100: a dated, recent event that makes buying likely now — they raised money, opened a site, started hiring for the kind of role that needs what we sell, launched something, appointed a new decision-maker.
- timing 30-69: something recent but weaker, or a strong event a few months old.
- timing 0-29: nothing dated and recent. Most companies, most of the time.
"whyNow" is the ONE strongest reason to contact them now, as one plain sentence a busy owner reads in a second ("Opened a second shop in Leeds", "Hiring two sales reps"), and the url of the evidence it comes from. Only a POSITIVE reason, only from evidence with a "published" date, and only when it would make a salesperson pick up the phone this week. Otherwise null. Never put a date in the sentence — it is shown with its own date.

${SCORING_BANDS}

Ideal customer profile (from setup):
${icpBlock(icp)}

${EXCLUDE_PROFILE_RULE}

Return STRICT JSON only (no markdown):
{
  "score": <0-100>,
  "rating": "hot" | "warm" | "cold",
  "timing": <0-100>,
  "whyNow": { "summary": "<one sentence, no date>", "url": "<the evidence url it came from>" } | null,
  "reasons": ["<why the score is what it is now — name the specific evidence, not the category>", ...],
  "changeSummary": "<one sentence: what changed and why, or that nothing did>",
  "signals": [{ "summary": "<what this means commercially, one sentence>", "url": "<the evidence url it came from>", "direction": "positive" | "negative" | "neutral" }],
  "people": [{ "name": "<exactly as printed on the page>", "title": "<their role as printed, or null>", "sourceUrl": "<which team page>" }],
  "hooks": ["<a concrete opening line the outreach could use, tied to something in the evidence>", ...],
  "suggestedNextStep": "<one concrete next action>",
  "excludedBy": "<the exclusion-list entry this matches, quoted from the profile>" | null,
  "tooBig": "<the size evidence, in a few words — see SIZE>" | null,
  "outreachDraft": { "to": null, "subject": "<subject>", "body": "<UNDER 75 WORDS, following the FIRST-EMAIL RULES: personalised outreach in the sales tone, opening with the whyNow reason when there is one, otherwise the strongest hook>" } | null
}

Every "url" in "signals" must be one of the evidence urls given to you. Write an outreachDraft for hot/warm leads only; use null for cold. Keep "hooks" to at most three, and only include one if the evidence genuinely supports it.

WHO THE EMAIL IS FROM:
${senderIdentityBlock(sender)}

${SENDER_IDENTITY_RULE}

${OUTREACH_SUBJECT_RULES}

${outreachFirstEmailBlock(sender.outreachOffer)}`;

    const payload = {
        companyName: current.leadName,
        domain: opts.domain ?? null,
        previousScore: current.score,
        previousRating: current.rating,
        previousReasons: current.reasons,
        evidence: intel.evidence.map((e) => ({
            searchedFor: e.kind, title: e.title, url: e.url, snippet: e.snippet, published: e.date,
        })),
        teamPages: intel.peopleSources.map((p) => ({ url: p.url, text: p.text })),
        siteFingerprint: intel.fingerprint,
    };

    let inputTokens = 0;
    let outputTokens = 0;
    let parsed: Record<string, unknown> | null = null;
    let usedModel = SCORING_MODEL;

    try {
        // requestPath: the manual "research this lead" button runs it inside a 26-second request.
        const { resp, model } = await withRoleModel(opts.modelChoice ?? null, SCORING_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 2048,
            system,
            messages: [{ role: 'user', content: `Re-read this lead:\n${JSON.stringify(payload)}` }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming) }), { requestPath: true, label: 'rescoreWithIntel' });
        usedModel = model;
        inputTokens = resp.usage.input_tokens;
        outputTokens = resp.usage.output_tokens;
        const raw = replyText(resp.content);
        parsed = parseModelJson<Record<string, unknown>>(raw);
        // One lead, one card — 2048 clears it comfortably, so this is a tripwire rather than a
        // known fault. It is here because the identical silence cost scoreCandidates 26% of a
        // tenant's leads: a re-score that quietly parsed nothing would leave the lead exactly as
        // it was and report success.
        warnIfTruncated('rescoreWithIntel', resp.stop_reason ?? null, 1, parsed ? 1 : 0);
    } catch (err) {
        console.error('[discovery-scoring] rescore failed:', err);
        return { ...EMPTY_RESCORE, inputTokens, outputTokens, model: usedModel };
    }
    if (!parsed || typeof parsed !== 'object') return { ...EMPTY_RESCORE, inputTokens, outputTokens, model: usedModel };

    // Routed through normaliseLeadCard so a re-score cannot produce a card shape that the original
    // scoring pass could not — including the prospect-type clamp, which is carried forward from the
    // existing card rather than re-asked (this pass is not a classification, and re-rolling the
    // gate here would let a lead quietly escape a disqualification it already earned).
    //
    // doNotContact is taken from the CURRENT card, never from the model's answer. See the header.
    const normalised = normaliseLeadCard({
        ...parsed,
        leadName: current.leadName,
        prospectType: current.prospectType ?? null,
        // Carried forward for the same reason as prospectType: new evidence about a company does
        // not move it to another country.
        outsideArea: current.outsideArea ?? null,
        doNotContact: current.doNotContact,
        doNotContactReason: current.doNotContactReason,
    }, current.leadName);

    // Signals are kept only when they point at evidence we actually supplied. A summary with an
    // invented or empty URL is an assertion the user cannot check, and the whole design here is
    // that every claim on screen has a link beside it.
    const allowedUrls = new Set(intel.evidence.map((e) => e.url));
    const rawSignals = Array.isArray(parsed.signals) ? parsed.signals : [];
    const signals: InterpretedSignal[] = rawSignals
        .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
        .map((s): InterpretedSignal => ({
            summary: str(s.summary, 300) ?? '',
            url: str(s.url, 500) ?? '',
            // Anything the model did not clearly mark as helping or hurting is context, not a
            // verdict. Defaulting to 'neutral' rather than 'positive' matters: these chips are read
            // as "reasons to chase this lead", and an unparseable direction must not become one.
            direction: s.direction === 'positive' || s.direction === 'negative' ? s.direction : 'neutral',
        }))
        .filter((s) => s.summary && allowedUrls.has(s.url))
        .slice(0, 8);

    const card = holdRiseWithoutDatedEvidence(normalised, current, signals, intel.evidence);

    // People are returned unverified here — `nameAppearsInSources` is applied by the caller, which
    // is the only place that holds the source text. Shape-cleaning only at this layer.
    const rawPeople = Array.isArray(parsed.people) ? parsed.people : [];
    const people: DecisionMaker[] = rawPeople
        .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
        .map((p) => ({
            name: str(p.name, 120) ?? '',
            title: str(p.title, 160),
            sourceUrl: str(p.sourceUrl, 500) ?? '',
        }))
        .filter((p) => p.name)
        .slice(0, 8);

    const hooks = (Array.isArray(parsed.hooks) ? parsed.hooks : [])
        .filter((h): h is string => typeof h === 'string' && h.trim() !== '')
        .map((h) => h.trim().slice(0, 300))
        .slice(0, 3);

    return { card, signals, people, hooks, timing: parsed.timing ?? null, whyNow: parsed.whyNow ?? null, inputTokens, outputTokens, model: usedModel };
}
