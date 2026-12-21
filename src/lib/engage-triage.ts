// src/lib/engage-triage.ts
// The model half of the Engage tab: is this post (LinkedIn, Instagram, or one the owner pasted) worth the owner's comment, and what would a
// good comment say? src/utils/engage.ts gathers the posts; this judges them and drafts in the brand's
// voice. The comment never sells (commentRules in src/config/engage.ts): on someone else's post a
// pitch gets ignored or reported, and the comment's job is to make readers curious about who wrote it.
//
// ⚠️ Never throws. A failed call returns no verdicts; the caller keeps nothing and says so.

import Anthropic from '@anthropic-ai/sdk';
import { parseModelJson, parseModelJsonArray } from '../utils/model-json';
import { adaptForModel, replyText } from '../config/model-options';
import { withRoleModel, type RoleModelChoice } from '../utils/assistant-model';
import { logMessageUsage } from '../utils/ai-usage';
import { SPECIAL_CATEGORY_RULE } from '../constants/special-category-rule';
import { commentRules, plainComment, ENGAGE_PLATFORM_LABELS, type EngagePlatform, type EngageReason } from '../config/engage';
import type { DiscussionSender } from './discussion-triage';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export const ENGAGE_MODEL = 'claude-haiku-5-5';
/** Posts judged per call — each verdict carries a comment of up to ~60 words. */
const GROUP_SIZE = 6;
const CALL_TIMEOUT_MS = 60_000;

export interface EngageCandidate {
    platform: EngagePlatform;
    title: string;
    snippet: string;
    author: string | null;
    reason: EngageReason;
    /** The topic or account that found it. */
    matched: string;
    /** True when the text is the post itself (pasted by the owner, or an Instagram caption), not Google's summary. */
    fullText?: boolean;
}

export interface EngageVerdict {
    score: number;
    why: string;
    /** Plain text, ready to paste. Null when the model judged it not worth a comment. */
    comment: string | null;
}

/** Who the call is billed to in the AI usage ledger. */
export interface EngageUsage { workspaceId: number; assistantId: number }

/** The business as the model sees it — the same sources the Discussions prompts read. Pure. */
export function engageBusinessBlock(sender: DiscussionSender): string {
    const lines: string[] = [];
    const name = (sender.businessName || '').trim();
    lines.push(name ? `The business: ${name}.` : 'The business has not been named in this workspace.');
    if (sender.businessDescription?.trim()) lines.push(`What it does: ${sender.businessDescription.trim()}`);
    if (sender.industry?.trim()) lines.push(`Industry: ${sender.industry.trim()}`);
    if (sender.productsBlock?.trim()) lines.push(sender.productsBlock.trim());
    if (sender.audienceBlock?.trim()) lines.push(sender.audienceBlock.trim());
    if (sender.knowledgeBlock?.trim()) lines.push(sender.knowledgeBlock.trim());
    if (sender.rulesBlock?.trim()) lines.push(sender.rulesBlock.trim());
    return lines.join('\n\n');
}

function systemPrompt(sender: DiscussionSender, goalBlock: string): string {
    return `You pick other people's public LinkedIn and Instagram posts that a small business owner should comment on to be noticed by the right audience, and draft the comment they would post.

${engageBusinessBlock(sender)}

For each post, decide:
- "score" 0-100: how worth the owner's comment it is. 80+ = squarely in the business's field, written for the people it wants to reach, and the owner has something real to add; 55-79 = relevant and the owner can add a useful point; below 55 = only a keyword overlap, a job advert, a news repost, an obvious advert, or nothing to add. Be strict.
- "why": one sentence for the owner — why this post, and what angle the comment takes. Quote nothing private.
- "comment": the comment to post, for score 55 or above; null below 55, or when the post is about grief, illness, layoffs or another sensitive personal matter, a political or religious argument, a giveaway, or a competitor's own product.

${goalBlock ? `${goalBlock}\n\n` : ''}${commentRules(sender.businessName)}
${SPECIAL_CATEGORY_RULE}

Only the post text given is known — for LinkedIn, Google's title and two-line summary; for Instagram, the caption. Do not assume anything else about the post or the person.`;
}

const ARRAY_SHAPE = `Return STRICT JSON only (no markdown): an array with ONE object per post, in the SAME ORDER as given, each carrying that post's "index":
[{ "index": <the post's index>, "score": <0-100>, "why": "<one sentence>", "comment": "<the comment>" | null }]`;

/**
 * The model's answers → one verdict per post, matched on "index" so a skipped or merged post can
 * never move a comment onto someone else's post. Answers without a usable index are trusted by
 * position only when the list is exactly as long as the group. Pure; exported for tests.
 */
export function alignVerdicts(list: unknown[], groupSize: number, offset: number): Array<EngageVerdict | null> {
    const byIndex = new Map<number, unknown>();
    for (const item of list) {
        const i = Number((item as { index?: unknown } | null)?.index);
        if (Number.isInteger(i) && i >= offset && i < offset + groupSize && !byIndex.has(i)) byIndex.set(i, item);
    }
    if (byIndex.size) return Array.from({ length: groupSize }, (_, k) => clampVerdict(byIndex.get(offset + k)));
    if (list.length === groupSize) return list.map((v) => clampVerdict(v));
    return Array.from({ length: groupSize }, () => null);
}

/** Clamp one model verdict. Pure; exported for tests. */
export function clampVerdict(raw: unknown): EngageVerdict | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const n = Number(r.score);
    if (!Number.isFinite(n)) return null;
    const score = Math.max(0, Math.min(100, Math.round(n)));
    const why = typeof r.why === 'string' ? r.why.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    const comment = typeof r.comment === 'string' && r.comment.trim() ? plainComment(r.comment) : null;
    return { score, why, comment: comment || null };
}

function postPayload(c: EngageCandidate, index: number) {
    return {
        index,
        platform: ENGAGE_PLATFORM_LABELS[c.platform],
        author: c.author,
        foundBy: c.reason === 'watched_account' ? 'an account the owner watches' : c.reason === 'pasted' ? 'the owner pasted it in' : `the topic "${c.matched}"`,
        title: c.title.slice(0, 300),
        [c.fullText ? 'postText' : 'summary']: c.snippet.slice(0, c.fullText ? 3000 : 500),
    };
}

export interface EngageTriageResult {
    /** Aligned with the input; null = not judged (the call failed or was cut off). */
    verdicts: Array<EngageVerdict | null>;
}

async function triageGroup(group: EngageCandidate[], offset: number, sender: DiscussionSender, goalBlock: string, modelChoice: RoleModelChoice | null, usage: EngageUsage | null): Promise<EngageTriageResult> {
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, ENGAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 3000,
            system: `${systemPrompt(sender, goalBlock)}\n\n${ARRAY_SHAPE}`,
            messages: [{ role: 'user', content: `Judge these ${group.length} posts:\n${JSON.stringify(group.map((c, i) => postPayload(c, offset + i)))}` }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: CALL_TIMEOUT_MS, maxRetries: 1 }) }), { requestPath: false, label: 'engage-triage' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'engage-triage' });
        const parsed = parseModelJsonArray(replyText(resp.content));
        const list = Array.isArray(parsed) ? parsed : [];
        return { verdicts: alignVerdicts(list, group.length, offset) };
    } catch (err) {
        console.error('[engage-triage] triage failed', err instanceof Error ? err.message : err);
        return { verdicts: group.map(() => null) };
    }
}

/** Judge every candidate, in small groups side by side. */
export async function triagePosts(
    candidates: EngageCandidate[], sender: DiscussionSender, goalBlock: string,
    modelChoice: RoleModelChoice | null = null, usage: EngageUsage | null = null,
): Promise<EngageTriageResult> {
    if (!candidates.length) return { verdicts: [] };
    const groups: Array<{ items: EngageCandidate[]; offset: number }> = [];
    for (let i = 0; i < candidates.length; i += GROUP_SIZE) groups.push({ items: candidates.slice(i, i + GROUP_SIZE), offset: i });
    const parts = await Promise.all(groups.map((g) => triageGroup(g.items, g.offset, sender, goalBlock, modelChoice, usage)));
    return { verdicts: parts.flatMap((p) => p.verdicts) };
}

/**
 * "Redraft" on a card: rewrite one comment, optionally to the owner's instruction. Plain text, or
 * null on failure.
 */
export async function redraftComment(
    c: EngageCandidate & { currentComment: string | null },
    instruction: string | null,
    sender: DiscussionSender,
    goalBlock: string,
    modelChoice: RoleModelChoice | null = null,
    usage: EngageUsage | null = null,
): Promise<string | null> {
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, ENGAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 600,
            system: `You draft the comment a person from this business would post under someone else's public post (LinkedIn, Instagram or Facebook, as given).

${engageBusinessBlock(sender)}

${goalBlock ? `${goalBlock}\n\n` : ''}${commentRules(sender.businessName)}
${SPECIAL_CATEGORY_RULE}

Return STRICT JSON only (no markdown): { "comment": "<the comment>" }`,
            messages: [{
                role: 'user',
                content: `${JSON.stringify(postPayload(c, 0))}\n\nThe current draft:\n${c.currentComment || '(none)'}\n\n${instruction ? `What the owner wants changed: ${instruction}` : 'Write a better comment.'}`,
            }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 20_000, maxRetries: 0 }) }), { requestPath: true, label: 'engage-redraft' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'engage-redraft' });
        const parsed = parseModelJson(replyText(resp.content)) as { comment?: unknown } | null;
        const comment = parsed && typeof parsed.comment === 'string' ? plainComment(parsed.comment) : '';
        return comment || null;
    } catch (err) {
        console.error('[engage-triage] redraft failed', err instanceof Error ? err.message : err);
        return null;
    }
}

// ── "Suggest for me" ─────────────────────────────────────────────────────────────────────────────

export interface WatchIdeas {
    /** Up to MAX_TOPICS plain-English subjects the business's audience posts about. */
    topics: string[];
    /** Instagram business or creator usernames the model believes exist. Checked before anyone sees them. */
    instagram: string[];
}

/**
 * First half of "Suggest for me": topics, and Instagram names to check. Accounts on LinkedIn and
 * Facebook groups are not asked for — they come from real searches (pickWatchSources). Null on failure.
 */
export async function proposeWatchIdeas(
    sender: DiscussionSender, goalBlock: string, current: { topics: string[]; instagram: string[] },
    modelChoice: RoleModelChoice | null = null, usage: EngageUsage | null = null,
): Promise<WatchIdeas | null> {
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, ENGAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 800,
            system: `You help a small business owner choose where to comment on other people's social media posts, so the people they want to reach notice them.

${engageBusinessBlock(sender)}

${goalBlock ? `${goalBlock}\n\n` : ''}Return:
- "topics": 5 short topics (2 to 6 words each) that the business's ideal customers and peers post about on LinkedIn and Instagram, worded the way they would write a post, not as marketing categories. Each one should find posts where this business has something real to add. No hashtags, no brand names.
- "instagram": up to 8 Instagram usernames of real, active business or creator accounts that the business's ideal customers already follow (publications, communities, well-known creators or organisations in this field). Only accounts you are confident exist under exactly that username. Never the business itself or a direct competitor.

Leave out anything already in the owner's lists.

Return STRICT JSON only (no markdown): { "topics": ["..."], "instagram": ["username", ...] }`,
            messages: [{ role: 'user', content: `Already in the owner's lists:\n${JSON.stringify(current)}` }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 30_000, maxRetries: 1 }) }), { requestPath: true, label: 'engage-suggest-ideas' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'engage-suggest' });
        const parsed = parseModelJson(replyText(resp.content)) as { topics?: unknown; instagram?: unknown } | null;
        if (!parsed) return null;
        const strings = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean);
        return { topics: strings(parsed.topics).slice(0, 8), instagram: strings(parsed.instagram).slice(0, 10) };
    } catch (err) {
        console.error('[engage-triage] suggest ideas failed', err instanceof Error ? err.message : err);
        return null;
    }
}

export interface SourceCandidate { key: string; label: string; evidence: string }

/**
 * Second half: from people found posting on the topics (LinkedIn) and groups found discussing them
 * (Facebook), keep the ones worth watching. Returns the kept keys per list, best first; null on failure.
 */
export async function pickWatchSources(
    sender: DiscussionSender, lists: { linkedin: SourceCandidate[]; facebook: SourceCandidate[] },
    modelChoice: RoleModelChoice | null = null, usage: EngageUsage | null = null,
): Promise<{ linkedin: string[]; facebook: string[] } | null> {
    if (!lists.linkedin.length && !lists.facebook.length) return { linkedin: [], facebook: [] };
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, ENGAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 800,
            system: `You choose which LinkedIn posters and Facebook groups a small business owner should keep an eye on, to comment where the people they want to reach will see it.

${engageBusinessBlock(sender)}

Each candidate was found by a web search and comes with what it posted or what the group is about. Keep one only when it posts regularly about things this business's customers care about, or gathers those customers. Drop recruiters, job adverts, news reposts, competitors selling the same thing, and anything only loosely related. Be strict: an empty list is fine.

Return STRICT JSON only (no markdown): { "linkedin": ["<key>", ...], "facebook": ["<key>", ...] } using the keys exactly as given, best first.`,
            messages: [{ role: 'user', content: JSON.stringify(lists) }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 30_000, maxRetries: 1 }) }), { requestPath: true, label: 'engage-suggest-pick' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'engage-suggest' });
        const parsed = parseModelJson(replyText(resp.content)) as { linkedin?: unknown; facebook?: unknown } | null;
        if (!parsed) return null;
        // Only keys that were offered: the model cannot add an account of its own here.
        const keep = (v: unknown, from: SourceCandidate[]) => (Array.isArray(v) ? v : []).filter((k): k is string => typeof k === 'string' && from.some((c) => c.key === k));
        return { linkedin: [...new Set(keep(parsed.linkedin, lists.linkedin))], facebook: [...new Set(keep(parsed.facebook, lists.facebook))] };
    } catch (err) {
        console.error('[engage-triage] suggest pick failed', err instanceof Error ? err.message : err);
        return null;
    }
}
