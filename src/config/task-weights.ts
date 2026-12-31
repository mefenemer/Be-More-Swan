// src/config/task-weights.ts
// What each kind of work is, and the pure rules for reading a cost — no database here, so anything can
// import it (see docs/task-metering.md).
//
// ⚠️ The numbers customers are charged live in the DATABASE (db/z-task-costs.sql), and a super admin
// changes them in Admin → Money → Task costs. Read them with getTaskCosts() from src/utils/task-costs.ts.
// DEFAULT_TASK_COSTS below is only what metering falls back to when the database cannot be read at all:
// editing it does not change what anyone is charged while the table is there.
//
// A task is one finished piece of work. Most work is 1. The few outputs that cost us real money per
// item are weighted so one allowance can cover them without a second meter: an AI video or music
// track (~20–30p of provider cost each) and an X post carrying a link (X bills ~$0.20 for one).
// A plain X text post costs nothing extra — it is part of the social post's own task.

import { switchedOn } from './dated-switch';

export const DEFAULT_TASK_WEIGHTS = {
    social_post: 1,
    blog_article: 1,
    lead_search: 1,
    // One Engage scan: the Social Media assistant finding posts worth commenting on and drafting the
    // comments (docs/engage-tab-plan.md). The same price as a Discussions scan (lead_search).
    engage_scan: 1,
    email_issue: 1,
    email_campaign: 1,
    outreach_email: 1,
    site_audit: 1,
    site_draft: 1,
    site_words: 1,
    ai_image: 1,
    ai_video: 20,
    // An AI presenter speaking (docs/video-producer-screen-walkthrough-plan.md §11.5, decision D-A3, 2026-11-17):
    // tasks PER SECOND the presenter is on screen (Kling AI Avatar v2 Standard costs us $0.056 a second).
    // ⚠️ A new charge: the Terms 30-day notice runs before the ai_presenter flag is switched on for customers.
    ai_presenter: 2,
    ai_music: 20,
    // A track the user marks as shareable keeps today's 3:5 discount against a private one.
    ai_music_shared: 12,
    // A voiceover (Video Producer plan, Phase 2, decided 2026-10-31: 1 per video). Costs us cents.
    ai_voiceover: 1,
    // A LONG voiceover (Phase 4 walkthroughs, up to 15,000 characters; owner, 2026-11-19): tasks for each FURTHER
    // started 2,500 characters after the first 2,500, on top of ai_voiceover. 0 = today's flat price. Raising it is a
    // price rise: make a change dated 30+ days after it is announced (Terms 5.2), as with ai_presenter. A post's
    // voiceover (1,200 characters at most) never reaches it. voiceoverTasks() below is the one rule.
    ai_voiceover_long: 0,
    x_link_post: 10,
    // The Business Mentor's background work (docs/business-mentor-plan.md §2.1, decided: 1 task each).
    mentor_research: 1,
    mentor_strategy: 1,
    mentor_review: 1,
    // The Clients page's Advice tab (src/utils/client-advice.ts): suggestions for each project and the business.
    client_advice: 1,
    // "Draft the words" for a printed flyer (docs/brand-designer-flyers-plan.md §3.7). Drawing the pages is free.
    flyer_words: 1,
    // Taking the background out of a picture in the design editor (owner, 2026-11-06): a paid AI call per picture.
    background_removal: 1,
    // The Video Producer reviewing the owner's own footage (owner decision D-F1, 2026-11-09): frames
    // read by AI plus the sound transcribed. Charged once per review that analyses a new video;
    // suggesting again from the same analysis is free (src/utils/footage-review.ts).
    footage_review: 2,
    caption_translation: 1,
    // "Make it a carousel" on a Top list post (docs/top-lists-plan.md, owner decision 4, 2026-11-15):
    // one task per carousel, never per slide. The slides are brand cards: no AI call, no provider cost.
    carousel: 1,
    // A meeting the Note Taker picked up from Google Meet, Teams or Zoom and wrote up by itself
    // (docs/meeting-apps-pickup-plan.md, owner decision D3, 2026-11-18). Checking for meetings is free, and so is a
    // meeting with no transcript. Pasted meetings stay free (counted like chat).
    meeting_pickup: 1,
    // The Note Taker joining a call itself as a bot (docs/note-taker-bot-plan.md, owner decision B3, 2026-11-19): tasks for
    // each STARTED 5 minutes it is in the call, charged once the minutes are filed. Nothing when it is never let in.
    // Nobody can be charged before launch: the meeting_bot flag stays off until the 30-day Terms notice has run
    // (docs/note-taker-bot-legal.md §1).
    meeting_bot_call: 1,
    // A product drafted from one photo by the Shopkeeper (docs/online-shop-review-plan.md §12, owner Q5, 2026-11-26):
    // one vision call; never charged when the photo shows no product (src/utils/shop-product-photo.ts).
    product_from_photo: 1,
    // A goal that corrected itself: the nightly optimizer rewrote one brief field to pull an off-track goal back
    // (autonomous-goal-optimizer.ts; owner, 2026-11-29: the customer pays, on every plan). Charged per change
    // applied, never for a run that changed nothing. 0 until the owner announces the charge in Admin → Money →
    // Task costs with 30 days' notice: Busywork Buster customers have had it free, so it is a price rise for them.
    goal_adjustment: 0,
    // Behind basicWorkCharged below (docs/basic-work-charging.md).
    chat_messages: 1,
    editing_helper: 1,
    design_round: 1,
    finished_design: 1,
} as const;

/** What one charge bought — logged on every task_ledger row so a disputed count can be explained. */
export type WorkKind = keyof typeof DEFAULT_TASK_WEIGHTS;

/** Every number a super admin can set: a weight per kind of work, and the two rates. */
export interface TaskCosts {
    weights: Record<WorkKind, number>;
    /** AI video by length: tasks for each second, once per-second pricing is on. */
    videoTasksPerSecond: number;
    /** Chat costs one task (weights.chat_messages) per this many delivered messages. */
    chatMessagesPerTask: number;
}

export const DEFAULT_TASK_COSTS: TaskCosts = {
    weights: { ...DEFAULT_TASK_WEIGHTS },
    videoTasksPerSecond: 4,
    chatMessagesPerTask: 10,
};

/**
 * Chat, editing helpers, free design rounds and finished designs start costing tasks on this switch
 * (owner, 2026-11-06). Terms 5.4 promise they do not, so it needs 30 days' notice first.
 * Netlify env BASIC_WORK_CHARGED_FROM: 'on', or the date it starts (src/config/dated-switch.ts). Unset = free.
 */
export function basicWorkCharged(now: Date = new Date()): boolean {
    return switchedOn(process.env.BASIC_WORK_CHARGED_FROM, now);
}

/**
 * AI video by length (owner, 2026-11-01): priced per second, because the models bill by the second
 * and a 10 s Kling 3.0 Pro clip costs us about twice a 5 s one (docs/ai-video-bakeoff-2026-11-01.md).
 *
 * Netlify env AI_VIDEO_PRICED_BY_SECOND: 'on', or the date it starts (src/config/dated-switch.ts).
 * Production is set to 2026-12-03, the date in the 30 days' notice sent 2026-11-02 (terms 5.2 /
 * 20.2); staging is 'on'. Unset, or before the date, every clip is the flat ai_video weight.
 */
export function videoPricedBySecond(now: Date = new Date()): boolean {
    return switchedOn(process.env.AI_VIDEO_PRICED_BY_SECOND, now);
}

/** Tasks for one AI clip of `seconds` (the BILLED length). The flat ai_video weight while per-second pricing is off. */
export function aiVideoTasks(seconds: number | null | undefined, costs: TaskCosts): number {
    if (!videoPricedBySecond() || !seconds || !(seconds > 0)) return costs.weights.ai_video;
    return Math.ceil(seconds) * costs.videoTasksPerSecond;
}

/** How a model-facing or generated line states the AI clip price, matching aiVideoTasks. */
export function aiVideoPriceText(costs: TaskCosts): string {
    return videoPricedBySecond()
        ? `${costs.videoTasksPerSecond} tasks a second of clip (${aiVideoTasks(5, costs)} for 5 seconds, ${aiVideoTasks(10, costs)} for 10)`
        : `${costs.weights.ai_video} tasks each`;
}

/** Kinds that are AI-generated media — the per-assistant autonomous media cap counts these. */
export const MEDIA_KINDS: readonly WorkKind[] = ['ai_image', 'ai_video', 'ai_presenter', 'ai_music', 'ai_music_shared', 'ai_voiceover'];

/** Customer-facing label for a usage breakdown row. */
export const WORK_KIND_LABELS: Record<WorkKind, string> = {
    social_post: 'Social posts',
    blog_article: 'Blog articles',
    lead_search: 'Lead searches',
    engage_scan: 'Engage scans',
    email_issue: 'Email issues',
    email_campaign: 'Email flows',
    outreach_email: 'Outreach emails',
    site_audit: 'Website audits',
    site_draft: 'Website drafts',
    site_words: 'Website copy',
    ai_image: 'AI images',
    ai_video: 'AI videos',
    ai_presenter: 'AI presenter (per second)',
    ai_music: 'AI music',
    ai_music_shared: 'AI music (shared)',
    ai_voiceover: 'AI voiceovers',
    ai_voiceover_long: 'AI voiceover (each further 2,500 characters)',
    x_link_post: 'X posts with a link',
    mentor_research: 'Business Mentor research',
    mentor_strategy: 'Business Mentor plan drafts',
    mentor_review: 'Business Mentor weekly reviews',
    client_advice: 'Advice on clients and projects',
    flyer_words: 'Flyer words',
    background_removal: 'Background removals',
    footage_review: 'Footage reviews',
    caption_translation: 'Caption translations',
    carousel: 'Carousels',
    meeting_pickup: 'Meetings picked up',
    meeting_bot_call: 'Note Taker in calls (per 5 minutes)',
    product_from_photo: 'Products from a photo',
    goal_adjustment: 'Goal adjustments',
    // No "every 10 messages" here: how often chat is charged is now a setting (chat_messages_per_task).
    chat_messages: 'Chat',
    editing_helper: 'Editing helpers',
    design_round: 'Design rounds',
    finished_design: 'Finished designs',
};

// ── The costs a super admin can change (Admin → Money → Task costs) ─────────────────────────────

/** One row per number in the table: every WorkKind, plus the two rates. */
export type CostKey = WorkKind | 'ai_video_per_second' | 'chat_messages_per_task';

export const COST_KEYS: readonly CostKey[] = [...(Object.keys(DEFAULT_TASK_WEIGHTS) as WorkKind[]), 'ai_video_per_second', 'chat_messages_per_task'];

export const COST_KEY_LABELS: Record<CostKey, string> = {
    ...WORK_KIND_LABELS,
    ai_video: 'AI video (any length)',
    ai_video_per_second: 'AI video (by length)',
    chat_messages: 'Chat (each charge)',
    chat_messages_per_task: 'How often chat is charged',
};

export function isCostKey(key: unknown): key is CostKey {
    return typeof key === 'string' && (COST_KEYS as readonly string[]).includes(key);
}

/** The value a key holds in a set of costs. */
export function costValue(costs: TaskCosts, key: CostKey): number {
    if (key === 'ai_video_per_second') return costs.videoTasksPerSecond;
    if (key === 'chat_messages_per_task') return costs.chatMessagesPerTask;
    return costs.weights[key];
}

/** The lowest value a key may be set to. Zero tasks = free; zero messages between charges would divide by nothing. */
export function minCost(key: CostKey): number {
    return key === 'chat_messages_per_task' ? 1 : 0;
}
export const MAX_COST = 1000;

/** Does moving this key from `from` to `to` cost the customer more? More messages per charge costs them less. */
export function isCostRise(key: CostKey, from: number, to: number): boolean {
    return key === 'chat_messages_per_task' ? to < from : to > from;
}

/** A cost in customer words: "1 task", "no tasks", "4 tasks a second", "every 10 messages". */
export function formatCost(key: CostKey, value: number): string {
    if (key === 'chat_messages_per_task') return `every ${value} message${value === 1 ? '' : 's'}`;
    if (value === 0) return 'no tasks';
    const tasks = `${value} task${value === 1 ? '' : 's'}`;
    if (key === 'ai_voiceover_long') return `${tasks} for each further ${VOICEOVER_CHARS_PER_STEP.toLocaleString('en-GB')} characters`;
    return key === 'ai_video_per_second' || key === 'ai_presenter' ? `${tasks} a second` : tasks;
}

/** Characters one voiceover task covers before ai_voiceover_long starts counting. */
export const VOICEOVER_CHARS_PER_STEP = 2500;

/**
 * Tasks for one AI voiceover of `chars` characters: ai_voiceover, plus ai_voiceover_long for each further started
 * 2,500 characters. 2,500 or fewer is ai_voiceover alone; 15,000 at 1 a step is 1 + 5 = 6. Pure.
 */
export function voiceoverTasks(chars: number, costs: TaskCosts): number {
    const steps = Math.max(1, Math.ceil(Math.max(0, chars) / VOICEOVER_CHARS_PER_STEP));
    return costs.weights.ai_voiceover + (steps - 1) * (costs.weights.ai_voiceover_long ?? 0);
}

/**
 * What a cost reads as today, for text a customer sees. `ai_video` follows the per-second switch, as
 * aiVideoTasks() does: "20 tasks" while every clip is flat, "4 tasks a second" once it is by length.
 * Matches task-costs.js label(), so a page and the server never word the same cost differently.
 * Null for a key that is not a cost.
 */
export function taskCostLabel(key: string, costs: TaskCosts, now: Date = new Date()): string | null {
    if (key === 'ai_video' && videoPricedBySecond(now)) return formatCost('ai_video_per_second', costs.videoTasksPerSecond);
    if (!(COST_KEYS as readonly string[]).includes(key)) return null;
    return formatCost(key as CostKey, costValue(costs, key as CostKey));
}

/**
 * Replace {{tasks.<cost key>}} in text kept in the database (help articles, plan features, assistant
 * showcases) with today's figure from Admin → Money → Task costs, e.g. "{{tasks.ai_image}}" → "1 task".
 * Unknown keys are left as they are, so a typo shows rather than silently reading as nothing.
 * The twin of fillPlanPriceTokens (src/utils/plan-price-tokens.ts) for prices.
 */
export function fillTaskCostTokens(text: string, costs: TaskCosts, now: Date = new Date()): string {
    if (!text || !text.includes('{{')) return text;
    return text.replace(/\{\{\s*tasks\.([a-z_]+)\s*\}\}/g, (whole, key: string) => taskCostLabel(key, costs, now) ?? whole);
}

/** fillTaskCostTokens over every string in a JSON-shaped value (an assistant showcase). */
export function fillTaskCostTokensDeep<T>(value: T, costs: TaskCosts, now: Date = new Date()): T {
    if (typeof value === 'string') return fillTaskCostTokens(value, costs, now) as unknown as T;
    if (Array.isArray(value)) return value.map((v) => fillTaskCostTokensDeep(v, costs, now)) as unknown as T;
    if (value && typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = fillTaskCostTokensDeep(v, costs, now);
        return out as T;
    }
    return value;
}
