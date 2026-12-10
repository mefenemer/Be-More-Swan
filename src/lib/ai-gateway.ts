// src/lib/ai-gateway.ts
// Centralized AI Gateway for all LLM calls in Be More Swan.
// US-AI-GW-1 (centralized routing) + US-AI-GW-2 (failover on 429/503).
//
// Config:
//   AI_GATEWAY_PRIMARY_MODEL   — defaults to claude-sonnet-5-5 (was claude-sonnet-4-6 until 2026-11-12)
//   AI_GATEWAY_FALLBACK_MODEL  — defaults to claude-haiku-5-5 (was claude-haiku-4-5-20251001)
//
// Changing the target model requires only an env-var update; no business logic changes needed.

import { sanitizeForModel } from '../utils/text-safe';
import Anthropic from '@anthropic-ai/sdk';
import { logAiUsage, serviceUnitPriceUsd, type DataCategory } from '../utils/ai-usage';
import { adaptForModel, modelOption, replyText, type ThinkingLevel } from '../config/model-options';
import { backgroundCacheOnFor, cacheTokensOf, systemForCall, type BackgroundCacheJob } from '../utils/prompt-cache';

export interface GatewayRequest {
    system: string;
    messages: Anthropic.MessageParam[];
    maxTokens?: number;
    /**
     * Total wall-clock budget for the whole call, in ms — including failover and any `pause_turn`
     * resumes. Optional, and unbounded when omitted, which is right for a worker that may run for
     * minutes.
     *
     * It matters for a call made inside a REQUEST. A Netlify synchronous function is killed at 26s,
     * and the platform's kill produces a response with NO BODY — so a handler that overruns cannot
     * report anything, however careful its own try/catch is. The browser gets an unexplained failure
     * and the user gets a generic message. Callers on a request path must pass a budget that leaves
     * room to serialise a reply.
     */
    deadlineMs?: number;
    /**
     * Who this call is for, so the gateway can record what it cost.
     *
     * ⚠️ Post generation — the product's single biggest AI consumer — was never recorded at all.
     * `process-content-jobs.ts` never called logAiUsage and neither did this module, so
     * `ai_usage_log` held only the ad-hoc paths (chat, quality review, rewrite, hooks). Measured on
     * production 2026-09-28: ten drafting jobs completed in thirty minutes while the table recorded
     * four calls in two hours. Token and cost attribution for the largest consumer simply did not
     * exist, which takes billing, task credits and per-workspace COGS with it — and it is why a
     * backlog's cost could not be read from our own database.
     *
     * Logging belongs HERE because this is the one place every model call passes through, and it is
     * the only place that knows which model actually answered after a failover.
     *
     * Every call is recorded, with or without this (2026-10-13). It used to be opt-in, on the
     * belief that about a dozen gateway callers logged for themselves — none did: the callers that
     * log their own usage all call the Anthropic SDK directly, never this module. Opt-in therefore
     * meant fourteen gateway callers (goal AI, the strategy agent, translation, quality review,
     * compliance checks…) cost $0 in ai_usage_log. Pass this to ATTRIBUTE the cost to a workspace
     * and assistant; a call without it is still counted in the platform total.
     *
     * ⚠️ So a caller must never ALSO call logAiUsage for a gateway call — that double-counts.
     */
    /**
     * The assistant ROLE's chosen model (src/utils/assistant-model.ts), when the caller has one.
     * Omitted = PRIMARY_MODEL, exactly as before. A chosen model is sent through adaptForModel()
     * (thinking room, no temperature), and if the API refuses the request for it the call is made
     * once more on PRIMARY_MODEL — a role setting must never be what stops a draft.
     */
    model?: string;
    thinking?: ThinkingLevel;
    /**
     * A background job whose system prompt is the same across a burst of calls (src/utils/prompt-cache.ts).
     * When platform_config `background_prompt_cache_jobs` lists it, the system prompt goes as one cached
     * block — the same text. Omitted = never cached, exactly as before. gatewayGenerate only.
     */
    cacheJob?: BackgroundCacheJob;
    usage?: {
        workspaceId?: number | null;
        userId?: number | null;
        assistantId?: number | null;
        dataCategories?: DataCategory[];
        taskRunId?: number | null;
        sessionId?: string | null;
    };
}

export interface GatewayResponse {
    /**
     * Why the model stopped. 'max_tokens' means the reply was CUT OFF — the single most useful
     * thing to know when a structured reply fails to parse, and previously invisible to callers,
     * which is why process-content-jobs could only report "likely truncated" as a guess.
     */
    stopReason: string | null;
    text: string;
    model: string;
    usedFallback: boolean;
    tokensInput: number | null;
    tokensOutput: number | null;
}

const PRIMARY_MODEL  = process.env.AI_GATEWAY_PRIMARY_MODEL  ?? 'claude-sonnet-5-5';
const FALLBACK_MODEL = process.env.AI_GATEWAY_FALLBACK_MODEL ?? 'claude-haiku-5-5';

const client = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    timeout: 24_000,
});

/**
 * Did this call run out of time? Callers on a request path need to tell a timeout apart from a real
 * failure, and they cannot do it by name: the SDK never sets `.name` on its error classes, so
 * `err.name === 'APIConnectionTimeoutError'` is inherited `'Error'` and never matches. Ask the
 * class itself, here, so the SDK stays behind this module.
 */
export function isTimeoutError(err: unknown): boolean {
    return err instanceof Anthropic.APIConnectionTimeoutError;
}

/**
 * Is this failure OURS — an account or key problem the reader cannot fix, and that retrying will
 * never clear?
 *
 * ⚠️ Callers were putting the caught error's `.message` straight into a user-facing field, and the
 * SDK's message is the upstream body verbatim. A reviewer opening a post was shown
 *
 *   The quality review could not run: 400 {"type":"error","error":{"type":"invalid_request_error",
 *   "message":"Your credit balance is too low to access the Anthropic API. Please go to Plans &
 *   Billing to upgrade or purchase credits."},"request_id":"req_011Cf…"}
 *
 * across the top of the modal — our billing state, our request id, and an instruction to go and top
 * up an account they have no access to. Ask this instead, and say something the reader can act on.
 *
 * Asked by CLASS wherever the SDK has one, because a status is a fact and a message is prose that
 * changes underneath you. The exhausted balance is the exception that has to be matched on text: it
 * arrives as a 400 invalid_request_error, indistinguishable by status from a malformed prompt.
 */
export function isUpstreamBlocked(err: unknown): boolean {
    if (err instanceof Anthropic.AuthenticationError) return true;    // 401 — key revoked or wrong
    if (err instanceof Anthropic.PermissionDeniedError) return true;  // 403
    if (err instanceof Anthropic.RateLimitError) return true;         // 429
    const msg = String((err as { message?: string } | null)?.message || '');
    return /credit balance|quota|billing|insufficient/i.test(msg);
}

function isFailoverError(err: unknown): boolean {
    if (err instanceof Anthropic.RateLimitError)     return true;  // 429
    if (err instanceof Anthropic.APIError && err.status === 503) return true;
    return false;
}

async function callModel(model: string, req: GatewayRequest, cacheOn = false): Promise<Anthropic.Message> {
    const params = {
        model,
        max_tokens: req.maxTokens ?? 1024,
        // Half-emoji in any part of the prompt make the whole request invalid JSON (text-safe.ts).
        // Cached or not, the same text (src/utils/prompt-cache.ts).
        system: sanitizeForModel(cacheOn ? systemForCall(req.system, true) : req.system),
        messages: sanitizeForModel(req.messages),
    };
    // A caller's deadline applies to EVERY model (2026-11-05). It used to reach thinking models only, so a
    // whole-site draft on any other model — or with no role model chosen — kept the client's 24s and
    // died at 3 × 24s ("Request timed out.") before the model could finish writing ~8k tokens.
    const deadline = req.deadlineMs ? { timeout: req.deadlineMs } : undefined;
    // EVERY call is adapted (2026-11-12): PRIMARY/FALLBACK are 5.5 models now, which reject sampling
    // settings and can open with a thinking block, so sending them raw as before would break. A
    // role's chosen model keeps its chosen thinking level; PRIMARY/FALLBACK run at Low. adaptForModel
    // leaves a previous-generation model (an env override) untouched.
    // A thinking model gets the caller's deadline, or 2 minutes in background work (no deadline),
    // rather than the client's 24s: the head-to-head measured Opus 5.5 at up to 22.6s on short
    // prompts, and drafts carry ~8k tokens. Request paths pass a deadline (gatewayRoleModel).
    const thinks = (modelOption(model)?.thinking ?? 'none') !== 'none';
    return client.messages.create(adaptForModel(params, model, model === req.model ? req.thinking : 'low') as Anthropic.MessageCreateParamsNonStreaming,
        thinks ? { timeout: req.deadlineMs ?? 120_000 } : deadline);
}

function isRequestRefusal(err: unknown): boolean {
    return err instanceof Anthropic.BadRequestError && !/credit balance|billing|quota/i.test(String(err.message));
}

export async function gatewayGenerate(req: GatewayRequest): Promise<GatewayResponse> {
    let response: Anthropic.Message;
    let usedFallback = false;

    let calledModel = req.model && modelOption(req.model) ? req.model : PRIMARY_MODEL;
    const cacheOn = await backgroundCacheOnFor(req.cacheJob);
    try {
        try {
            response = await callModel(calledModel, req, cacheOn);
        } catch (roleErr) {
            if (calledModel === PRIMARY_MODEL || !isRequestRefusal(roleErr)) throw roleErr;
            console.error(`[ai-gateway] ${calledModel} refused the request; retrying on ${PRIMARY_MODEL}`, roleErr instanceof Error ? roleErr.message : roleErr);
            calledModel = PRIMARY_MODEL;
            response = await callModel(calledModel, req, cacheOn);
        }
    } catch (primaryErr) {
        if (!isFailoverError(primaryErr)) {
            // 400 Bad Request and other non-retriable errors are NOT falled over (AC4)
            throw primaryErr;
        }
        // AC2: 429 or 503 → route to fallback transparently (AC3)
        console.warn('[ai-gateway] primary model error, failing over to', FALLBACK_MODEL, primaryErr instanceof Error ? primaryErr.message : primaryErr);
        response = await callModel(FALLBACK_MODEL, req, cacheOn);
        usedFallback = true;
    }

    const text = replyText(response.content);
    await recordUsage(req, response.usage?.input_tokens ?? 0, response.usage?.output_tokens ?? 0, usedFallback ? FALLBACK_MODEL : calledModel, cacheTokensOf(response.usage));
    return {
        text,
        stopReason: response.stop_reason ?? null,
        model: response.model,
        usedFallback,
        // The whole input, cached parts included, as before caching existed.
        tokensInput:  response.usage ? (response.usage.input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0) : null,
        tokensOutput: response.usage?.output_tokens ?? null,
    };
}

/**
 * Write one ai_usage_log row for a call that has just succeeded.
 *
 * Awaited (2026-11-12) but never able to throw: a book-keeping failure must not turn a generated post
 * into a failed job. It used to be fire-and-forget, and a Netlify function frozen at its return lost
 * the write (see logAiUsage). logAiUsage swallows its own errors; the catch here covers the rest.
 *
 * ⚠️ The model KEY WE INVOKED, not `response.model`. The API resolves a request for
 * `claude-sonnet-4-6` into a dated id, and `ai_model_pricing` is keyed on the undated constant —
 * every other caller in the codebase logs its own `MODEL` constant, so recording the dated string
 * here would match no pricing row and quietly write every drafting call in at $0.00, which is the
 * exact hole this change exists to close. Still accurate after a failover, because the caller passes
 * the model it actually called.
 */
async function recordUsage(req: GatewayRequest, inputTokens: number, outputTokens: number, modelKey: string, cache: { cacheReadTokens: number; cacheWriteTokens: number } = { cacheReadTokens: 0, cacheWriteTokens: 0 }): Promise<void> {
    const u = req.usage ?? {};
    try {
        await logAiUsage({
            workspaceId:  u.workspaceId  ?? null,
            userId:       u.userId       ?? null,
            assistantId:  u.assistantId  ?? null,
            model:        modelKey,
            inputTokens,
            outputTokens,
            ...cache,
            taskRunId:    u.taskRunId    ?? null,
            sessionId:    u.sessionId    ?? null,
            dataCategories: u.dataCategories,
        });
    } catch (err) {
        console.error('[ai-gateway] usage logging failed (the call itself succeeded)', err);
    }
}

/**
 * Claude's server-side web search is billed per search on top of the tokens, so a grounded call
 * records it as a second row ('anthropic-web-search', 0 tokens, priced per search). Recorded here,
 * once, for every grounded caller — callers must not log it again. Awaited, like the token row since
 * 2026-11-12: background callers (the System Map review) can be frozen as soon as they return, which would
 * lose a fire-and-forget write of a fee that was already paid. Never throws.
 */
async function recordSearchFee(req: GatewayRequest, searches: number): Promise<void> {
    if (!(searches > 0)) return;
    const u = req.usage ?? {};
    try {
        await logAiUsage({
            workspaceId:  u.workspaceId  ?? null,
            userId:       u.userId       ?? null,
            assistantId:  u.assistantId  ?? null,
            model:        'anthropic-web-search',
            inputTokens:  0,
            outputTokens: 0,
            costUsdOverride: (searches * serviceUnitPriceUsd('anthropic-web-search')).toFixed(6),
            taskRunId:    u.taskRunId    ?? null,
            sessionId:    u.sessionId    ?? null,
            dataCategories: u.dataCategories,
        });
    } catch (err) {
        console.error('[ai-gateway] web search fee logging failed (the call itself succeeded)', err);
    }
}

// ── Web search ───────────────────────────────────────────────────────────────────────────────
// A second entry point rather than a flag on gatewayGenerate, because the caller needs something
// gatewayGenerate deliberately does not return: the URLs the SEARCH TOOL actually returned, as
// distinct from URLs the model wrote in its prose.
//
// That distinction is the whole point. A model asked to "verify this statistic" with no search
// ability will happily produce a confident, plausible, non-existent citation — and in a compliance
// control a fabricated source is worse than no source, because it launders an unverified claim into
// a filed one. Callers must check a proposed URL against `searchedUrls` and reject anything that
// isn't there.

export interface GroundedResponse extends GatewayResponse {
    /** Every URL returned by the search tool itself. The allow-list for any citation. */
    searchedUrls: string[];
    /** How many searches actually ran. Zero means the model answered without looking anything up. */
    searchCount: number;
}

/**
 * The tool spec differs by model generation, and sending the wrong one is a 400 rather than a
 * graceful degrade — so pick it from the model id.
 */
function webSearchTool(model: string): Anthropic.Messages.ToolUnion {
    const dynamicFiltering = /opus-4-(6|7|8)|opus-5|sonnet-5|sonnet-4-6|fable-5/.test(model);
    return {
        type: dynamicFiltering ? 'web_search_20260209' : 'web_search_20250305',
        name: 'web_search',
        max_uses: 4,
    } as Anthropic.Messages.ToolUnion;
}

/** Pull the URLs out of the search tool's own result blocks — never out of the model's text. */
function collectSearchedUrls(content: Anthropic.ContentBlock[]): { urls: string[]; searches: number } {
    const urls: string[] = [];
    let searches = 0;
    for (const block of content as any[]) {
        if (block?.type === 'server_tool_use' && block?.name === 'web_search') searches++;
        if (block?.type !== 'web_search_tool_result') continue;
        // An ERROR result is an object, a success is an array. Indexing an error object silently
        // yields undefined, which would read as "no sources found" instead of "the search failed".
        const results = block.content;
        if (!Array.isArray(results)) continue;
        for (const r of results) if (typeof r?.url === 'string') urls.push(r.url);
    }
    return { urls: [...new Set(urls)], searches };
}

/**
 * Generate with the server-side web search tool available. Same failover rules as gatewayGenerate.
 *
 * `pause_turn` is handled by resuming: a search-heavy turn can hit the server-side iteration cap,
 * and treating that as a finished answer would silently truncate the verification mid-search.
 */
export async function gatewayGenerateGrounded(req: GatewayRequest): Promise<GroundedResponse> {
    // A role's chosen model (the Business Mentor's research, §4.5) is adapted like gatewayGenerate's;
    // if the API refuses the request for it, the search is made once more on PRIMARY_MODEL.
    const roleModel = req.model && modelOption(req.model) ? req.model : null;
    let model = roleModel ?? PRIMARY_MODEL;
    let usedFallback = false;

    // ── Staying inside the caller's budget ──────────────────────────────────────────────────────
    // This function can make FIVE model calls: the primary, a failover, and up to three pause_turn
    // resumes. At the client's 24s ceiling that is ~120s of wall clock — against a 26s cap on the
    // request paths that call it. Overrunning is not a slow answer, it is a BODYLESS platform 502
    // the handler never gets to explain (see deadlineMs).
    //
    // So each call is given only the time that actually remains, and an optional extra call is only
    // started when there is enough left to be worth starting. Running out returns what has been
    // gathered so far — a real, if thinner, answer — rather than throwing away a paid-for search.
    const startedAt = Date.now();
    const remaining = () => (req.deadlineMs === undefined ? Infinity : req.deadlineMs - (Date.now() - startedAt));
    // Below this there is not enough time for a search round trip to return anything useful, and
    // starting one only risks the overrun this budget exists to prevent.
    const MIN_CALL_MS = 6_000;

    const run = (m: string, messages: Anthropic.MessageParam[]) => {
        const left = remaining();
        const params = {
            model: m,
            max_tokens: req.maxTokens ?? 1024,
            system: sanitizeForModel(req.system),
            messages: sanitizeForModel(messages),
            tools: [webSearchTool(m)],
        };
        // A thinking model searching in background work (no deadline) gets 3 minutes a call, not the
        // client's 24 s: thinking plus up to four searches runs well past it.
        // Every model is adapted, as in callModel: PRIMARY/FALLBACK are 5.5 models since 2026-11-12.
        const thinks = (modelOption(m)?.thinking ?? 'none') !== 'none';
        return client.messages.create(adaptForModel(params, m, m === roleModel ? req.thinking : 'low') as Anthropic.MessageCreateParamsNonStreaming,
            left === Infinity ? (thinks ? { timeout: 180_000 } : undefined) : {
            timeout: Math.max(MIN_CALL_MS, left),
            // A `timeout` is per ATTEMPT, not per call: the SDK retries a connection timeout
            // maxRetries times (default 2) before it ever throws, so a 20s budget silently became
            // ~61s of wall clock — past the 26s function cap, which is a BODYLESS kill the caller
            // cannot report. When a deadline is given, the deadline has to be the whole story.
            maxRetries: 0,
        });
    };

    let messages = [...req.messages];
    let response: Anthropic.Message;
    try {
        try {
            response = await run(model, messages);
        } catch (roleErr) {
            if (model !== roleModel || model === PRIMARY_MODEL || !isRequestRefusal(roleErr)) throw roleErr;
            console.error(`[ai-gateway] grounded call: ${model} refused the request; retrying on ${PRIMARY_MODEL}`, roleErr instanceof Error ? roleErr.message : roleErr);
            model = PRIMARY_MODEL;
            response = await run(model, messages);
        }
    } catch (primaryErr) {
        if (!isFailoverError(primaryErr)) throw primaryErr;
        // A failover is a second full call. With no room for one, the caller is better served by the
        // original error than by an overrun that reports nothing at all.
        if (remaining() < MIN_CALL_MS) {
            console.warn('[ai-gateway] grounded call: no budget left to fail over, surfacing primary error');
            throw primaryErr;
        }
        console.warn('[ai-gateway] primary model error on grounded call, failing over to', FALLBACK_MODEL);
        model = FALLBACK_MODEL;
        usedFallback = true;
        response = await run(model, messages);
    }

    const allContent: Anthropic.ContentBlock[] = [...response.content];
    // Every resume is billed as its own call, so the usage is the SUM — recording only the last
    // response undercounted a search-heavy turn by up to three quarters.
    let tokensIn = response.usage?.input_tokens ?? 0;
    let tokensOut = response.usage?.output_tokens ?? 0;
    // Resume a paused turn rather than accepting a half-finished search. Bounded twice — by a fixed
    // iteration cap so a runaway loop cannot burn search quota on one click, and by the time budget
    // so a legitimate resume cannot push the request past its deadline.
    for (let i = 0; i < 3 && response.stop_reason === 'pause_turn'; i++) {
        if (remaining() < MIN_CALL_MS) {
            console.warn('[ai-gateway] grounded call: budget spent, returning a paused turn unresumed');
            break;
        }
        messages = [...messages, { role: 'assistant', content: response.content as any }];
        response = await run(model, messages);
        allContent.push(...response.content);
        tokensIn += response.usage?.input_tokens ?? 0;
        tokensOut += response.usage?.output_tokens ?? 0;
    }

    const { urls, searches } = collectSearchedUrls(allContent);
    const text = allContent.filter(b => b.type === 'text').map(b => (b as any).text).join('\n').trim();

    await recordUsage(req, tokensIn, tokensOut, model);
    await recordSearchFee(req, searches);
    return {
        text,
        stopReason: response.stop_reason ?? null,
        model: response.model,
        usedFallback,
        tokensInput:  tokensIn,
        tokensOutput: tokensOut,
        searchedUrls: urls,
        searchCount: searches,
    };
}
