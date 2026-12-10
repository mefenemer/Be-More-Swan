// src/lib/discussion-triage.ts
// The model half of the Discussions tab: is this forum thread someone this business could genuinely
// help, and what would a good reply say? src/utils/discussions.ts gathers the threads; this judges
// them. The reply says in its own words that the writer works at the business, where it names it;
// withDisclosure() adds a disclosure line in code whenever it doesn't (src/config/discussion-sites.ts).
//
// ── The reply is help first ──────────────────────────────────────────────────────────────────────
// A reply that is an advert gets removed and gets the account banned, and it is the thing the DMCC
// Act and every community's rules are aimed at. So the prompt asks for the answer a knowledgeable
// person would give, with the business mentioned at most once and only where it really fits — and
// for no reply at all when the honest answer is "this isn't for us".
//
// ⚠️ Never throws. A failed call returns no verdicts; the caller keeps nothing and says so.

import { backgroundCacheOnFor, systemForCall } from '../utils/prompt-cache';
import Anthropic from '@anthropic-ai/sdk';
import { parseModelJson, parseModelJsonArray } from '../utils/model-json';
import { adaptForModel, replyText } from '../config/model-options';
import { withRoleModel, type RoleModelChoice } from '../utils/assistant-model';
import { logMessageUsage } from '../utils/ai-usage';
import { SPECIAL_CATEGORY_RULE } from '../constants/special-category-rule';
import type { SenderIdentity } from '../config/sender-identity';
import { MAX_TOPICS, TOPIC_MAX_CHARS, TOPIC_WORDING_RULES, normaliseTopics, sourceInfo, type DiscussionFit, type DiscussionSource } from '../config/discussion-sites';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export const TRIAGE_MODEL = 'claude-haiku-5-5';
/** Threads judged per call — each verdict carries a reply of up to ~150 words. */
const GROUP_SIZE = 5;
const CALL_TIMEOUT_MS = 60_000;
/** How much of a thread's page text the model sees. */
export const THREAD_TEXT_CHARS = 4000;

export interface TriageCandidate {
    site: DiscussionSource;
    title: string;
    snippet: string;
    /** The thread page's text, when it could be read (robots.txt allowing). Empty = snippet only. */
    pageText: string;
}

export interface TriageVerdict {
    relevance: number;
    fit: DiscussionFit;
    why: string;
    /** Before withDisclosure(). Null when the model judged it not worth a reply. */
    reply: string | null;
}

/**
 * The sender, plus what the rest of the Lead Generator already reads about the business. With only
 * the Business Information summary, "Ask … to improve" told Be More Swan "You don't build websites"
 * and swapped "I need a website" for a blog topic: its description and catalogue named the Blog
 * Writer, and nothing else it saw mentioned the Website Assistant. The website's own pages, Brand
 * Knowledge, the assistant's Rules and who it sells to all say more — loadDiscussionSender()
 * (src/utils/discussions.ts) loads them for every Discussions prompt.
 */
export type DiscussionSender = SenderIdentity & {
    /** loadBusinessKnowledgeBlock — Brand Knowledge documents, links and the approved strategy. */
    knowledgeBlock?: string | null;
    /** loadAssistantRulesBlock — this assistant's and the workspace's active Rules. */
    rulesBlock?: string | null;
    /** discussionAudienceBlock — who it sells to and who is not a customer, from its set-up. */
    audienceBlock?: string | null;
};

/** Everything the model knows about the business, for all three Discussions prompts. Pure. */
export function businessBlock(sender: DiscussionSender, opts: { discussionReply?: boolean } = {}): string {
    const lines: string[] = [];
    const name = (sender.businessName || '').trim();
    lines.push(name ? `The business: ${name}.` : 'The business has not been named in this workspace.');
    if (sender.businessDescription?.trim()) lines.push(`What it does: ${sender.businessDescription.trim()}`);
    if (sender.industry?.trim()) lines.push(`Industry: ${sender.industry.trim()}`);
    if (sender.websiteUrl?.trim()) lines.push(`Website: ${sender.websiteUrl.trim()}`);
    if (sender.productsBlock?.trim()) lines.push(sender.productsBlock.trim());
    if (sender.audienceBlock?.trim()) lines.push(sender.audienceBlock.trim());
    // A forum reply carries no link (replyRules) — here the pages only say what the business offers.
    if (sender.siteDirectoryBlock?.trim()) lines.push(`${sender.siteDirectoryBlock.trim()}\n${opts.discussionReply && senderIsPlatform(sender) ? PLATFORM_SITE_PAGES_IN_DISCUSSIONS : SITE_PAGES_IN_DISCUSSIONS}`);
    if (sender.knowledgeBlock?.trim()) lines.push(sender.knowledgeBlock.trim());
    lines.push(`Everything above together is what the business offers — a service named anywhere in it (its website's pages included) is one it really provides, even when the description or Products & Services leave it out.`);
    if (sender.rulesBlock?.trim()) lines.push(sender.rulesBlock.trim());
    return lines.join('\n\n');
}

/** Who the business sells to, from the Lead Generator's set-up (icpFromOnboarding). Pure; null when unanswered. */
export function discussionAudienceBlock(icp: Record<string, unknown> | null | undefined): string | null {
    const industries = icp?.targetIndustries;
    const who = Array.isArray(industries) ? industries.filter((v) => typeof v === 'string' && v.trim()).join(', ')
        : typeof industries === 'string' ? industries.trim() : '';
    const not = typeof icp?.excludeProfile === 'string' ? icp.excludeProfile.trim() : '';
    const lines = [who ? `Who it sells to: ${who}.` : '', not ? `Not its customers: ${not}.` : ''].filter(Boolean);
    return lines.length ? lines.join('\n') : null;
}

export const SITE_PAGES_IN_DISCUSSIONS = 'In Discussions these pages only tell you what the business offers: never put a link or web address in a forum reply.';
/** Be More Swan's own drafts: the same, but leaves room for PLATFORM_LINK_RULE (review of PR #999 — the flat
 *  "never put a … web address" came first and would have silenced the link-when-asked exception). */
export const PLATFORM_SITE_PAGES_IN_DISCUSSIONS = 'In Discussions these pages only tell you what the business offers: never link to them or put their addresses in a forum reply. The reply rules below allow one exception, for the home page address only.';

/**
 * True when the workspace IS Be More Swan. 2026-12-01: every Be More Swan draft named five rivals
 * and never Be More Swan — "Never mention Be More Swan" (meant to keep customers' replies from
 * naming the platform they draft on) overrode "Mention the business at most ONCE" when the
 * business and the platform were the same.
 */
export function senderIsPlatform(sender: Pick<DiscussionSender, 'businessName'>): boolean {
    return /^\s*be\s*more\s*swan\b/i.test(sender.businessName || '');
}

/**
 * Be More Swan's own drafts only. 2026-12-01 a prod redraft said the Website Assistant's work "waits
 * for your OK … unless you choose otherwise", borrowing the Draft Approvals plan feature (posts,
 * articles, emails). Websites have no auto-publish: only the Publish button on the Website tab puts
 * changes live, and the chat never sends publish (netlify/functions/sites.ts header). Keep in step.
 */
export const PLATFORM_WEBSITE_PUBLISH_FACT = 'The Website Assistant never publishes on its own: website changes stay a draft until the owner presses Publish, and no setting changes that. Never say website changes can go live automatically, or "unless you choose otherwise".';

/**
 * Be More Swan's own drafts only. 2026-12-01 a prod draft for "moving off Wix" said "switching means
 * rebuilding rather than copying across" and never offered the Website import — the prompt didn't know
 * it exists. The builders named here each have an adapter in src/utils/site-builders/index.ts (tests
 * check it); shop products, bookings and app widgets are not copied (docs/site-import-platforms/wix.md); fonts are matched to a hosted pairing, not copied (fontKeyFor in src/utils/site-import-theme.ts).
 */
export const PLATFORM_SITE_IMPORT_FACT = 'The Website Assistant can import an existing website from Wix, Squarespace, WordPress, Shopify, Webflow, GoDaddy and most other site builders: it copies the pages\' words, pictures, menu and colours, with a close match to their fonts, into a draft the owner checks before publishing. Shop products, bookings, members\' areas and other apps are not copied and have to be set up again. So when the poster is moving from another builder, never say moving to the business means rebuilding from scratch.';

/**
 * Be More Swan's own drafts only (owner, 2026-12-01). The owner wanted www.bemoreswan.com on every reply;
 * a repeated same-domain link reads as promotion (r/smallbusiness rule 2) and trips Reddit's spam filters,
 * so it goes in ONLY when the poster asks for a recommendation. The profile bio carries it otherwise.
 */
export const PLATFORM_SITE_ADDRESS = 'www.bemoreswan.com';
export const PLATFORM_LINK_RULE = `The one exception to "no link": ONLY when the original poster directly asks for a recommendation, a tool, or what people use, end the sentences about Be More Swan with the bare address ${PLATFORM_SITE_ADDRESS} — once, no other link, never on a line of its own. When they did not ask, no link at all.`;

/** How the reply is written. The platform rule names Be More Swan only for other businesses. Pure. */
export function replyRules(sender: Pick<DiscussionSender, 'businessName'>): string {
    const name = (sender.businessName || '').trim() || 'the business';
    const platformRule = senderIsPlatform(sender)
        ? `- Never mention AI writing this reply, or an assistant drafting it. Be More Swan IS the business here: name it as the rule above says.
- ${PLATFORM_WEBSITE_PUBLISH_FACT}
- ${PLATFORM_SITE_IMPORT_FACT}
- ${PLATFORM_LINK_RULE}`
        : '- Never mention Be More Swan, this platform, AI, or an assistant.';
    return `HOW THE REPLY IS WRITTEN — it is posted by a real person from the business, under their own name, on a public forum:
- Answer what the ORIGINAL POSTER asked, in their words. The snippet or thread text may include other people's replies — do not answer those instead, and do not bring in products, platforms or needs the poster never raised.
- Answer the question first, properly: the advice a knowledgeable, honest person would give, useful even to a reader who never buys anything.
- Other companies' products (competitors): AT MOST TWO named in the whole reply, COUNTING the one the poster already uses, together in ONE short sentence. Never describe a competitor at length. Still never make the reply only about the business — forums remove adverts.
- Mention the business at most ONCE, and only where it genuinely fits what they asked. When it fits, give it two or three sentences: what it does for this exact need, concretely, as described above. In that same passage say plainly, in the first person, that you work there — for example "I work at ${name}, and …" — never hide it. Never invent features, prices, offers, reviews or results — name a product only as it is described above. A setting or behaviour described for one product (approvals, auto-publishing, limits) belongs to that product only — never say another product has it.
- Plain, conversational, no marketing language, no headings, no emojis, no hashtags, no sign-off. Under 150 words.
- Do NOT add a separate "(Full disclosure …)" line, a sign-off or a link${senderIsPlatform(sender) ? ' (one exception below)' : ''}. If the reply names the business without saying you work there, a disclosure line is added automatically.
- Never claim to be a customer, a neutral user, or anyone other than someone from this business.
${platformRule}
${SPECIAL_CATEGORY_RULE}`;
}

function systemPrompt(sender: DiscussionSender): string {
    return `You find public forum threads where a small business could genuinely help someone, and draft the reply a person from that business would post.

${businessBlock(sender, { discussionReply: true })}

For each thread, decide:
- "relevance" 0-100: how well what this business offers answers what the person is asking. 80+ = they are asking for exactly this kind of product or service; 50-79 = the business has real expertise to offer on the question; below 50 = only a keyword overlap, not a fit. Be strict: most threads that match a keyword are NOT a fit.
- "fit": "asking_for" when the person wants a product or service like this business's; "can_help" when they want advice the business is qualified to give.
- "why": one sentence for the business owner — what the person needs and why this business can help. Quote nothing private.
- "reply": the reply to post, for relevance 50 or above; null below 50, or when the thread is a complaint, a news story, a job post, already answered and closed, or not something a business should step into.

${replyRules(sender)}

Only the thread text given is known — do not assume anything else about the thread or the person.`;
}

const ARRAY_SHAPE = `Return STRICT JSON only (no markdown): an array with ONE object per thread, in the SAME ORDER as given:
[{ "relevance": <0-100>, "fit": "asking_for" | "can_help", "why": "<one sentence>", "reply": "<the reply>" | null }]`;

function clampVerdict(raw: unknown): TriageVerdict | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const n = Number(r.relevance);
    if (!Number.isFinite(n)) return null;
    const relevance = Math.max(0, Math.min(100, Math.round(n)));
    const fit: DiscussionFit = r.fit === 'asking_for' ? 'asking_for' : 'can_help';
    const why = typeof r.why === 'string' ? r.why.replace(/\s+/g, ' ').trim().slice(0, 400) : '';
    const reply = typeof r.reply === 'string' && r.reply.trim() ? r.reply.trim().slice(0, 2000) : null;
    return { relevance, fit, why, reply };
}

function threadPayload(c: TriageCandidate, index: number) {
    return {
        index,
        site: sourceInfo(c.site).label,
        title: c.title.slice(0, 300),
        // Google's two lines, then the page itself when we could read it.
        snippet: c.snippet.slice(0, 500),
        threadText: c.pageText ? c.pageText.slice(0, THREAD_TEXT_CHARS) : null,
    };
}

/** Who the call is billed to in the AI usage ledger. */
export interface TriageUsage { workspaceId: number; assistantId: number }

export interface TriageResult {
    /** Aligned with the input; null = not judged (the call failed or was cut off). */
    verdicts: Array<TriageVerdict | null>;
    inputTokens: number;
    outputTokens: number;
}

async function triageGroup(group: TriageCandidate[], offset: number, sender: DiscussionSender, modelChoice: RoleModelChoice | null, usage: TriageUsage | null): Promise<TriageResult> {
    try {
        // The same instructions for every group of a run (the business and its rules; the threads are in the
        // user message), so with the switch on they are read from the cache — same text (prompt-cache.ts).
        const cacheOn = await backgroundCacheOnFor('discussion_triage');
        const { resp, model: used } = await withRoleModel(modelChoice, TRIAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 4096,
            system: systemForCall(`${systemPrompt(sender)}\n\n${ARRAY_SHAPE}`, cacheOn),
            messages: [{ role: 'user', content: `Judge these ${group.length} threads:\n${JSON.stringify(group.map((c, i) => threadPayload(c, offset + i)))}` }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: CALL_TIMEOUT_MS, maxRetries: 1 }) }), { requestPath: false, label: 'discussion-triage' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'discussion-triage' });
        const parsed = parseModelJsonArray(replyText(resp.content));
        const list = Array.isArray(parsed) ? parsed : [];
        return {
            verdicts: group.map((_, i) => clampVerdict(list[i])),
            // The whole input, cached parts included.
            inputTokens: resp.usage.input_tokens + (resp.usage.cache_read_input_tokens ?? 0) + (resp.usage.cache_creation_input_tokens ?? 0),
            outputTokens: resp.usage.output_tokens,
        };
    } catch (err) {
        console.error('[discussion-triage] triage failed', err instanceof Error ? err.message : err);
        return { verdicts: group.map(() => null), inputTokens: 0, outputTokens: 0 };
    }
}

/** Judge every candidate, in small groups side by side. */
export async function triageThreads(candidates: TriageCandidate[], sender: DiscussionSender, modelChoice: RoleModelChoice | null = null, usage: TriageUsage | null = null): Promise<TriageResult> {
    if (!candidates.length) return { verdicts: [], inputTokens: 0, outputTokens: 0 };
    const groups: Array<{ items: TriageCandidate[]; offset: number }> = [];
    for (let i = 0; i < candidates.length; i += GROUP_SIZE) groups.push({ items: candidates.slice(i, i + GROUP_SIZE), offset: i });
    const parts = await Promise.all(groups.map((g) => triageGroup(g.items, g.offset, sender, modelChoice, usage)));
    return {
        verdicts: parts.flatMap((p) => p.verdicts),
        inputTokens: parts.reduce((n, p) => n + p.inputTokens, 0),
        outputTokens: parts.reduce((n, p) => n + p.outputTokens, 0),
    };
}

/**
 * Rewrite one reply — "Redraft" on a card, or the chat's redraft card. `instruction` is what the
 * user asked for, in their words. Returns the reply before withDisclosure(), or null on failure.
 */
export async function redraftReply(
    c: TriageCandidate & { currentReply: string | null },
    instruction: string | null,
    sender: DiscussionSender,
    modelChoice: RoleModelChoice | null = null,
    usage: TriageUsage | null = null,
): Promise<string | null> {
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, TRIAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 1024,
            system: `You draft the reply a person from this business would post on a public forum thread.

${businessBlock(sender, { discussionReply: true })}

${replyRules(sender)}

Return STRICT JSON only (no markdown): { "reply": "<the reply>" }`,
            messages: [{
                role: 'user',
                content: `${JSON.stringify(threadPayload(c, 0))}\n\nThe current draft:\n${c.currentReply || '(none)'}\n\n${instruction ? `What the business owner wants changed: ${instruction}` : 'Write a better reply.'}`,
            }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 20_000, maxRetries: 0 }) }), { requestPath: true, label: 'discussion-redraft' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'discussion-redraft' });
        const parsed = parseModelJson(replyText(resp.content)) as { reply?: unknown } | null;
        const reply = parsed && typeof parsed.reply === 'string' ? parsed.reply.trim().slice(0, 2000) : '';
        return reply || null;
    } catch (err) {
        console.error('[discussion-triage] redraft failed', err instanceof Error ? err.message : err);
        return null;
    }
}

/** One topic as the user wrote it and the wording suggested for it. `to === from` = already fine. */
export interface TopicSuggestion { from: string; to: string; why: string }

/**
 * "Ask … to improve" beside the Topics box, and the chat's improve_topics card: reword each topic
 * so the site: search finds the most relevant threads (TOPIC_WORDING_RULES). One suggestion per
 * topic, in order — nothing is saved; the user applies it or keeps their own. Null on failure.
 */
export async function improveTopicWording(
    topics: string[],
    sender: DiscussionSender,
    siteLabels: string[],
    modelChoice: RoleModelChoice | null = null,
    usage: TriageUsage | null = null,
): Promise<TopicSuggestion[] | null> {
    const from = normaliseTopics(topics);
    if (!from.length) return null;
    try {
        const { resp, model: used } = await withRoleModel(modelChoice, TRIAGE_MODEL, async (model, thinking) => ({ model, resp: await anthropic.messages.create(adaptForModel({
            model,
            max_tokens: 1024,
            system: `You help a small business choose the search topics that find public forum threads where someone is asking for what it sells.

${businessBlock(sender)}

The forums searched: ${siteLabels.join(', ') || 'Reddit, LinkedIn'}.

${TOPIC_WORDING_RULES}

Rewrite EACH topic you are given into the wording most likely to find relevant threads about the SAME subject. If one is already well worded, return it unchanged. Keep the same number of topics, in the same order.

Return STRICT JSON only (no markdown): [{ "topic": "<the improved topic>", "why": "<under 15 words, for the business owner: what changed and why it finds more>" }]`,
            messages: [{ role: 'user', content: JSON.stringify(from) }],
        }, model, thinking) as Anthropic.MessageCreateParamsNonStreaming, { timeout: 20_000, maxRetries: 0 }) }), { requestPath: true, label: 'discussion-topics' });
        await logMessageUsage(resp, used, { ...usage, sessionId: 'discussion-topics' });
        return topicSuggestionsFromModel(from, parseModelJsonArray(replyText(resp.content)));
    } catch (err) {
        console.error('[discussion-triage] topic wording failed', err instanceof Error ? err.message : err);
        return null;
    }
}

/** Line the model's answer up with the user's topics, cleaned like a saved topic. Pure. Null = unusable. */
export function topicSuggestionsFromModel(from: string[], parsed: unknown): TopicSuggestion[] | null {
    if (!Array.isArray(parsed) || !parsed.length) return null;
    const out: TopicSuggestion[] = from.slice(0, MAX_TOPICS).map((topic, i) => {
        const r = (parsed[i] && typeof parsed[i] === 'object' ? parsed[i] : {}) as Record<string, unknown>;
        const to = typeof r.topic === 'string' ? normaliseTopics([r.topic])[0] : undefined;
        const why = typeof r.why === 'string' ? r.why.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
        return { from: topic, to: (to || topic).slice(0, TOPIC_MAX_CHARS), why: to && to !== topic ? why : '' };
    });
    return out;
}
