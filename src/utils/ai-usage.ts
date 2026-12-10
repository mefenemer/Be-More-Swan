/**
 * src/utils/ai-usage.ts
 *
 * US-ADM-3.1.1: AI Token Usage Logging & COGS Dashboard
 *
 * Fire-and-forget utility to log one AI call to ai_usage_log.
 * costUsd is calculated server-side from aiModelPricing rates. A model with no pricing row falls
 * back to LIST_PRICE_PER_1K below — it used to be stored as $0, and nothing seeds ai_model_pricing,
 * so a fresh environment recorded every call as free and the COGS dashboard read £0 margin-cost for
 * every workspace. A row in ai_model_pricing still wins, so an admin can correct a rate without a
 * deploy.
 */

import { getDb } from '../../db/client';
import { aiUsageLog, aiModelPricing, aiAssistants } from '../../db/schema';
import { eq } from 'drizzle-orm';

// US-GDPR-4.2.2: valid data category labels
export type DataCategory =
    | 'general'
    | 'business_context'
    | 'pii_redacted'
    | 'special_category_suspected'
    | 'financial'
    | 'health';

/**
 * Anthropic list prices, USD per 1,000 tokens (input, output). Keyed on the exact model strings the
 * code calls — the gateway and every direct caller log the constant they invoked, not the dated id
 * the API echoes back. A model missing from here AND from ai_model_pricing still records $0, so add
 * a line when a new model goes into use.
 */
export const LIST_PRICE_PER_1K: Record<string, { input: number; output: number }> = {
    // Partner Ops admin chat (admin-partners-chat.ts), and its refusal fallback.
    'claude-opus-5-5':           { input: 0.004, output: 0.02 },
    'claude-opus-4-8':           { input: 0.005, output: 0.025 },
    'claude-sonnet-4-6':         { input: 0.003, output: 0.015 },
    // Choosable per assistant role (src/config/model-options.ts) — keep the two lists in step.
    'claude-sonnet-5-5':         { input: 0.002, output: 0.01 },
    'claude-haiku-5-5':          { input: 0.0001, output: 0.0005 },
    'claude-haiku-4-5-20251001': { input: 0.001, output: 0.005 },
    'claude-haiku-4-5':          { input: 0.001, output: 0.005 },
    // Voyage embeddings (src/utils/kb-embeddings.ts): $0.02 per million tokens, no free tier for
    // this model (docs.voyageai.com/docs/pricing, 2026-10-13). Embeddings have no output tokens.
    'voyage-3.5-lite':           { input: 0.00002, output: 0 },
};

/** Anthropic prompt caching, as a share of the model's input price: reading a cached opening costs a
 *  tenth; writing it (the 5-minute cache) costs 1.25×. src/utils/prompt-cache.ts. */
export const CACHE_READ_PRICE_FACTOR = 0.1;
export const CACHE_WRITE_PRICE_FACTOR = 1.25;

/** Cost of one call in USD, as a 6-dp string. Pure — the rate lookup is the caller's. `inputTokens` is
 *  the UNCACHED input only (the API's usage.input_tokens); cached reads and writes are priced apart. */
export function costUsdFor(
    inputTokens: number, outputTokens: number, rate: { input: number; output: number } | null,
    cache: { readTokens?: number; writeTokens?: number } = {},
): string {
    if (!rate) return '0';
    const cachedInput = (cache.readTokens ?? 0) * CACHE_READ_PRICE_FACTOR + (cache.writeTokens ?? 0) * CACHE_WRITE_PRICE_FACTOR;
    return (((inputTokens + cachedInput) / 1000) * rate.input + (outputTokens / 1000) * rate.output).toFixed(6);
}

export interface AiUsageParams {
    workspaceId?: number | null;
    userId?: number | null;
    assistantId?: number | null;
    model: string;               // must match aiModelPricing.modelKey, e.g. 'gpt-4o-mini'
    inputTokens: number;
    outputTokens: number;
    /** Prompt caching (src/utils/prompt-cache.ts): the API's usage.cache_read_input_tokens and
     *  cache_creation_input_tokens. Priced at their own rates; the row's input_tokens records ALL input
     *  (uncached + read + written), so prompt-size figures read the same with caching on or off. */
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    taskRunId?: number | null;
    sessionId?: string | null;
    // US-GDPR-4.2.2: data categories present in the prompt. Defaults to ['general'].
    dataCategories?: DataCategory[];
    /** A cost already worked out by the caller (media is priced per item, not per token). Skips
     *  the token-rate lookup entirely. */
    costUsdOverride?: string;
}

/**
 * Write one row to ai_usage_log.
 * ⚠️ AWAIT IT (2026-11-12). It used to say "call with `await logAiUsage(...)`", and every caller did:
 * a Netlify function can be frozen the moment it returns, so a write started just before the return
 * often never ran — a live Haiku call on staging returned 200 and left no row, and COGS and the
 * System Map read low by however many were lost. It never throws, so awaiting it can't fail a job;
 * it only adds one small insert. tests/usage-writes-awaited.test.ts holds every caller to this.
 * Bounded: an await waits at most USAGE_WRITE_WAIT_MS, so a slow database can delay a draft by that
 * much and no more (the write carries on; only that rare slow one can still be lost).
 */
export const USAGE_WRITE_WAIT_MS = 2_500;

export function logAiUsage(params: AiUsageParams): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const write = writeUsageRow(params);
    const limit = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
            console.warn(`[ai-usage] usage write for ${params.model} still running after ${USAGE_WRITE_WAIT_MS} ms — not waiting longer`);
            resolve();
        }, USAGE_WRITE_WAIT_MS);
    });
    return Promise.race([write, limit]).finally(() => clearTimeout(timer));
}

async function writeUsageRow(params: AiUsageParams): Promise<void> {
    try {
        const db = getDb();

        // Look up per-token pricing for this model; the list price when there is no row.
        const [pricing] = params.costUsdOverride != null ? [] : await db
            .select({
                inputCostPer1kTokens:  aiModelPricing.inputCostPer1kTokens,
                outputCostPer1kTokens: aiModelPricing.outputCostPer1kTokens,
            })
            .from(aiModelPricing)
            .where(eq(aiModelPricing.modelKey, params.model))
            .limit(1);

        const rate = pricing
            ? { input: parseFloat(pricing.inputCostPer1kTokens), output: parseFloat(pricing.outputCostPer1kTokens) }
            : LIST_PRICE_PER_1K[params.model] ?? null;
        const cacheRead = params.cacheReadTokens ?? 0;
        const cacheWrite = params.cacheWriteTokens ?? 0;
        const costUsd = params.costUsdOverride ?? costUsdFor(params.inputTokens, params.outputTokens, rate, { readTokens: cacheRead, writeTokens: cacheWrite });

        // A caller that knows only the assistant (the quality reviewer, for one) still belongs to a
        // workspace, and the COGS dashboard groups by workspace — an unattributed row is a cost
        // charged to nobody's margin.
        let workspaceId = params.workspaceId ?? null;
        if (workspaceId == null && params.assistantId) {
            const [a] = await db.select({ orgId: aiAssistants.organisationId }).from(aiAssistants)
                .where(eq(aiAssistants.id, params.assistantId)).limit(1);
            workspaceId = a?.orgId ?? null;
        }

        await db.insert(aiUsageLog).values({
            workspaceId,
            userId:         params.userId       ?? null,
            assistantId:    params.assistantId  ?? null,
            model:          params.model,
            inputTokens:    params.inputTokens + cacheRead + cacheWrite,
            outputTokens:   params.outputTokens,
            costUsd,
            taskRunId:      params.taskRunId    ?? null,
            sessionId:      params.sessionId    ?? null,
            dataCategories: params.dataCategories?.length ? params.dataCategories : ['general'],
        });
    } catch (err) {
        console.error('[ai-usage] Failed to write usage log row:', err);
        // Never re-throw — logging failure must not block the AI response
    }
}

/**
 * Record a direct Anthropic SDK call (one that does not go through src/lib/ai-gateway.ts, which
 * records its own). Pass the response as returned and the model constant you CALLED — not
 * `response.model`, which is the dated id the API echoes and matches no price. Never throws.
 * AWAIT it — see logAiUsage.
 */
export function logMessageUsage(
    response: { usage?: { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null } | null | undefined,
    model: string,
    ctx: Omit<AiUsageParams, 'model' | 'inputTokens' | 'outputTokens'> = {},
): Promise<void> {
    if (!response?.usage) return Promise.resolve();
    return logAiUsage({
        ...ctx,
        model,
        inputTokens: response.usage.input_tokens ?? 0,
        outputTokens: response.usage.output_tokens ?? 0,
        // A cached call's input is split three ways; each part is priced at its own rate (2026-12-10).
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
    });
}

// ── AI media (fal images and video, Stability music) ──────────────────────────────────────────────
// Priced per ITEM, not per token, so these rows carry 0 tokens and a cost worked out here. Written to
// the same ai_usage_log so the COGS dashboard's per-workspace margin includes them — before
// 2026-10-13 AI images, the likeliest second-biggest cost after drafting, were in no ledger at all.
//
// List prices as published on 2026-10-13 — check them against the provider's invoice and update:
//   • fal FLUX 1.1 Pro: $0.04 per megapixel, ROUNDED UP per image (fal's own wording), so a
//     1024×1024 image (1.05 MP) is billed as 2 MP. Rounded up here too: overstating a cost is the
//     safe error in a margin view.
//   • fal FLUX.2 Pro (fal model page 2026-11-02): $0.03 for the first output megapixel, $0.015 per
//     additional one, rounded up, where 1 MP is 1024×1024 — so 1024×1024 is $0.03, 1024×1280 $0.045.
//   • fal Hailuo 2.3 Standard text-to-video: $0.28 per 6 s, $0.56 per 10 s.
//   • fal Kling image-to-video (fal pricing page 2026-10-31): v2.5 Turbo Pro $0.07/s, v3 Pro $0.14/s.
//   • Stability Stable Audio 3.0: 26 credits per SUCCESSFUL track at $0.01 a credit.
//   • fal Kling AI Avatar v2 Standard (the AI presenter, 2026-11-15): $0.0562 per second.
export const MEDIA_LIST_PRICE_USD: Record<string, { perMegapixel?: number; firstMegapixel?: { first: number; extra: number }; perDuration?: Record<number, number>; perSecond?: number; perItem?: number }> = {
    'fal-ai/flux-pro/v1.1': { perMegapixel: 0.04 },
    'fal-ai/flux-2-pro': { firstMegapixel: { first: 0.03, extra: 0.015 } },
    // Priced per clip LENGTH, not per second: 10 s is not 10/6 of 6 s.
    'fal-ai/minimax/hailuo-2.3/standard/text-to-video': { perDuration: { 6: 0.28, 10: 0.56 } },
    'fal-ai/kling-video/v2.5-turbo/pro/image-to-video': { perDuration: { 5: 0.35, 10: 0.70 } },
    'fal-ai/kling-video/v3/pro/image-to-video': { perDuration: { 3: 0.42, 4: 0.56, 5: 0.70, 6: 0.84, 8: 1.12, 10: 1.40, 15: 2.10 } },
    'stable-audio-3': { perItem: 0.26 },
    // The AI presenter (fal model page 2026-11-15): $0.0562 per output second, billed by the second.
    'fal-ai/kling-video/ai-avatar/v2/standard': { perSecond: 0.0562 },
    // Background removal (fal-gateway.ts removeImageBackground). fal lists it at "$0 per compute second" on both
    // fal.ai/models/fal-ai/birefnet/v2 and fal.ai/pricing (read 2026-11-23). Priced here so it is a known $0, not
    // an unpriced model; raise it if fal starts charging.
    'fal-ai/birefnet/v2': { perItem: 0 },
};

/** Cost of one media generation in USD (6 dp). Pure. An unpriced model is '0'. */
export function mediaCostUsd(model: string, opts: { images?: Array<{ width?: number | null; height?: number | null }>; durationSeconds?: number | null }): string {
    const p = MEDIA_LIST_PRICE_USD[model];
    if (!p) return '0';
    let usd = 0;
    if (p.perMegapixel != null) {
        for (const img of opts.images ?? []) {
            const mp = img.width && img.height ? Math.ceil((img.width * img.height) / 1_000_000) : 1;
            usd += mp * p.perMegapixel;
        }
    }
    if (p.firstMegapixel) {
        for (const img of opts.images ?? []) {
            const mp = img.width && img.height ? Math.max(1, Math.ceil((img.width * img.height) / (1024 * 1024))) : 1;
            usd += p.firstMegapixel.first + (mp - 1) * p.firstMegapixel.extra;
        }
    }
    if (p.perDuration) {
        // An unlisted length is priced at the longest listed clip — overstating is the safe error.
        const d = opts.durationSeconds ?? 0;
        usd += p.perDuration[d] ?? Math.max(...Object.values(p.perDuration));
    }
    if (p.perSecond != null) usd += p.perSecond * Math.max(0, opts.durationSeconds ?? 0);
    if (p.perItem != null) usd += p.perItem;
    return usd.toFixed(6);
}

/** Record one SUCCESSFUL media generation. Never throws; AWAIT it — see logAiUsage. */
export function logMediaCost(
    model: string,
    opts: { images?: Array<{ width?: number | null; height?: number | null }>; durationSeconds?: number | null },
    ctx: Omit<AiUsageParams, 'model' | 'inputTokens' | 'outputTokens' | 'costUsdOverride'> = {},
): Promise<void> {
    if (!MEDIA_LIST_PRICE_USD[model]) console.warn(`[ai-usage] no media price for ${model} — logged at $0; add it to MEDIA_LIST_PRICE_USD`);
    return logAiUsage({ ...ctx, model, inputTokens: 0, outputTokens: 0, costUsdOverride: mediaCostUsd(model, opts) });
}

// ── Per-call services (search, contact lookups) ───────────────────────────────────────────────────
// Neither is priced in tokens. Defaults are the providers' published prices on 2026-10-13 for the
// smallest paid tier; set the env var to your actual rate once you buy a bigger pack.
//   • Serper: $1.00 per 1,000 searches on the $50 pack (down to $0.30 on the largest).
//   • Hunter: 1 credit per EMAIL FOUND by a domain search (none if nothing is found); Starter is
//     €49 for 2,000 credits ≈ $0.0285 a credit. A domain search can return up to 10 emails, so
//     one lookup can cost up to 10 credits — the units logged are the emails Hunter returned.
export const SERVICE_UNIT_PRICE_USD: Record<string, { envVar: string; fallback: number; unit: string }> = {
    'serper-search': { envVar: 'SERPER_COST_USD_PER_QUERY', fallback: 0.001, unit: 'search' },
    'hunter-domain-search': { envVar: 'HUNTER_COST_USD_PER_CREDIT', fallback: 0.0285, unit: 'credit' },
    // Email Finder: 1 credit per address FOUND for a named person, none on a miss — the same credit.
    'hunter-email-finder': { envVar: 'HUNTER_COST_USD_PER_CREDIT', fallback: 0.0285, unit: 'credit' },
    // Claude's server-side web search: $10 per 1,000 searches, on top of tokens (Anthropic pricing).
    // Logged by the gateway for every grounded call (src/lib/ai-gateway.ts recordSearchFee).
    'anthropic-web-search': { envVar: 'ANTHROPIC_WEB_SEARCH_USD', fallback: 0.01, unit: 'search' },
    // Recall.ai Note Taker bot (cost audit 2026-11-23, docs/cost-logging-audit.md): pay-as-you-go "$0.50/hr of
    // recording" + "$0.15/h" for Recall's built-in transcript, "prorated to the second" (recall.ai/pricing, read
    // 2026-11-23). Units are fractional HOURS (recallBotHours). The bot hour runs from the join attempt to leaving,
    // waiting room included (Recall runs the bot the whole time — overstating is the safe error); the transcript only
    // covers time in the call. Logged once per bot when it reaches a final state (meeting-bot-db.ts logRecallBotCost).
    'recall-bot-hour': { envVar: 'RECALL_BOT_USD_PER_HOUR', fallback: 0.5, unit: 'hour' },
    'recall-transcript-hour': { envVar: 'RECALL_TRANSCRIPT_USD_PER_HOUR', fallback: 0.15, unit: 'hour' },
    // Resend: overage is $0.90 per 1,000 emails on Pro (resend.com/pricing, read 2026-11-23). The plan's included
    // emails are a fixed fee, so this is the marginal price — the safe (higher) error. Logged for sends a workspace
    // causes (send-outbound-email.ts); platform mail (sign-in, notifications) stays unattributed.
    'resend-email': { envVar: 'RESEND_COST_USD_PER_EMAIL', fallback: 0.0009, unit: 'email' },
};

export function serviceUnitPriceUsd(service: string): number {
    const def = SERVICE_UNIT_PRICE_USD[service];
    if (!def) return 0;
    const raw = process.env[def.envVar];
    const fromEnv = raw === undefined || raw === '' ? NaN : Number(raw);
    return Number.isFinite(fromEnv) && fromEnv >= 0 ? fromEnv : def.fallback;
}

/**
 * Record a per-call service charge (a Serper search, a Hunter lookup) in ai_usage_log, so the COGS
 * view's per-workspace margin includes it. `units` is what the provider bills: searches for Serper,
 * credits (emails returned) for Hunter. Zero units records nothing. Never throws.
 */
export function logServiceCost(
    service: string,
    units: number,
    ctx: Omit<AiUsageParams, 'model' | 'inputTokens' | 'outputTokens' | 'costUsdOverride'> = {},
): Promise<void> {
    if (!(units > 0)) return Promise.resolve();
    return logAiUsage({ ...ctx, model: service, inputTokens: 0, outputTokens: 0, costUsdOverride: (units * serviceUnitPriceUsd(service)).toFixed(6) });
}

// ── Compute and transcription (Remotion renders, whisper) ─────────────────────────────────────────
// Added 2026-11-12 for the System Map (docs/system-map-plan.md): these were the last paid calls in no
// ledger. Same ai_usage_log, 0 tokens, a cost worked out here.
//   • Remotion Lambda: Remotion's own `costs.accruedSoFar` (USD) for the render — an estimate from AWS
//     Lambda list prices, logged once per render that ran (a failed render still spent compute).
//   • whisper-1: $0.006 per minute of audio (OpenAI pricing, as used by voiceoverCostUsd in lib/tts.ts).
//   • gpt-4o-mini-tts speech: ~$0.015 per minute of audio; the tour estimates minutes from words at 150/min.
export const REMOTION_USAGE_MODEL = 'remotion-lambda';
export const WHISPER_USD_PER_MINUTE = 0.006;
export const SPEECH_USD_PER_MINUTE = 0.015;

/** ElevenLabs Scribe, $0.20 an hour (elevenlabs.io/pricing/api, 2026-11-12) — the usual transcriber since then. */
export const SCRIBE_USD_PER_MINUTE = 0.2 / 60;

/** Who transcribed: ElevenLabs Scribe or OpenAI whisper-1 (src/lib/tts.ts Transcript.provider). */
export type Transcriber = 'elevenlabs' | 'openai';

/** Transcription cost for `durationS` seconds of audio, billed to the second with a 1 s floor. Pure. */
export function transcriptionCostUsd(durationS: number | null | undefined, by: Transcriber = 'openai'): string {
    const s = Number.isFinite(durationS as number) && (durationS as number) > 0 ? (durationS as number) : 1;
    return ((s / 60) * (by === 'elevenlabs' ? SCRIBE_USD_PER_MINUTE : WHISPER_USD_PER_MINUTE)).toFixed(6);
}

/** Speech cost estimated from the text: 150 spoken words a minute. Pure. */
export function speechCostFromTextUsd(text: string): string {
    const words = (text.trim().match(/\S+/g) ?? []).length;
    return (Math.max(words / 150, 1 / 60) * SPEECH_USD_PER_MINUTE).toFixed(6);
}

/** Record one finished Remotion render's compute. A null/0 cost records nothing. Never throws; AWAIT it. */
export function logRenderCost(costUsd: number | null | undefined, ctx: Omit<AiUsageParams, 'model' | 'inputTokens' | 'outputTokens' | 'costUsdOverride'> = {}): Promise<void> {
    if (!(typeof costUsd === 'number' && costUsd > 0)) return Promise.resolve();
    return logAiUsage({ ...ctx, model: REMOTION_USAGE_MODEL, inputTokens: 0, outputTokens: 0, costUsdOverride: costUsd.toFixed(6) });
}

/** Fractional hours from `from` to `to`, whole seconds rounded up (Recall prorates to the second). Pure. */
export function recallBotHours(from: Date | null | undefined, to: Date | null | undefined): number {
    if (!from || !to) return 0;
    const ms = to.getTime() - from.getTime();
    return ms > 0 ? Math.ceil(ms / 1000) / 3600 : 0;
}

/**
 * What one Recall bot is billed, in hours. `joiningAt` = when it set off (the bot's join_at: Recall starts joining
 * then, and it is the send time for a bot sent "now"); `joinedAt` = admitted to the call (null if it never was);
 * `leftAt` = gone. The bot hours run from the join attempt — never later than admission — to leaving; the transcript
 * hours only from admission. Pure.
 */
export function recallBotBilling(b: { joiningAt: Date | null | undefined; joinedAt: Date | null | undefined; leftAt: Date | null | undefined }): { botHours: number; transcriptHours: number } {
    const end = b.leftAt ?? null;
    const admitted = b.joinedAt ?? null;
    let start = b.joiningAt ?? admitted;
    if (start && admitted && start.getTime() > admitted.getTime()) start = admitted;
    return { botHours: recallBotHours(start, end), transcriptHours: recallBotHours(admitted, end) };
}

/** Record one whisper transcription. Never throws; AWAIT it. */
export function logTranscriptionCost(durationS: number | null | undefined, ctx: Omit<AiUsageParams, 'model' | 'inputTokens' | 'outputTokens' | 'costUsdOverride'> = {}, by: Transcriber = 'openai'): Promise<void> {
    return logAiUsage({ ...ctx, model: by === 'elevenlabs' ? 'eleven_scribe' : 'whisper-1', inputTokens: 0, outputTokens: 0, costUsdOverride: transcriptionCostUsd(durationS, by) });
}
