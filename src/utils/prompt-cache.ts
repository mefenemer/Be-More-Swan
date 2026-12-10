/**
 * src/utils/prompt-cache.ts — prompt caching for the chat's system prompt, without changing a word of it.
 *
 * Anthropic caches the OPENING of a prompt: a later call that starts with the same text reads that part
 * at a tenth of the input price (and writing it the first time costs 1.25×). The chat's system prompt
 * opens with text that is the same on every turn — today's date, the business, the role's fixed
 * instructions — and only then reaches the live data (posts, leads, snapshots). So a role prompt marks
 * the place where the live data starts with CACHE_CUT, and the chat sends the text before it as a
 * cached block and the rest as a second block. The order and the words are exactly as before: the
 * model reads the same prompt, so its behaviour cannot change because of this.
 *
 * Switched on per role by platform_config `chat_prompt_cache_roles` (a JSON list of role keys, e.g.
 * ["social_media_manager"]). Missing or empty = off for every role: the marker is removed and the
 * prompt goes as one plain string, as it always did. Changing the row takes effect within 30 s.
 *
 * Between turns (2026-12-10): most chat turns come within 5 minutes of the last one in the same
 * conversation (prod, 30 days: Lead Generator 80%, Website 74%, Social 58%, Blog 54%, Mentor 49%). So, with
 * the switch on, the WHOLE system prompt is also marked, and so is the conversation up to the new message
 * (messagesForCall). When nothing in the prompt changed since the last turn, the next turn reads all of it
 * at a tenth of the price; when the live part did change (a lead moved, a post was added), it reads the
 * fixed opening and pays 1.25× for the rest. Still the same words in the same order.
 *
 * ⚠️ CACHE_CUT must never reach the model. Every system prompt that may hold a role prompt goes
 * through systemForCall() (cached or not) or stripCacheCut() (anything else, e.g. the handoff call).
 */

import { getPlatformConfig, CONFIG_KEYS } from './platform-config';

/** Where the cacheable opening of a role prompt ends. Joined in with '\n\n' like every other block. */
export const CACHE_CUT = '[[chat-cache-cut]]';

const CUT_WITH_GAP = `\n\n${CACHE_CUT}`;

/** Anthropic caches nothing shorter than this (tokens, model-dependent). Below it a split is pointless. */
export const MIN_CACHE_CHARS = 8_000;

export type SystemBlock = { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } };

/** The prompt with every marker removed: exactly the text the model has always been sent. Pure. */
export function stripCacheCut(system: string): string {
    return system.split(CUT_WITH_GAP).join('').split(CACHE_CUT).join('');
}

/**
 * The `system` value for one call. Off, or too short to cache: the plain string with the marker removed.
 * On: text blocks whose texts, put together, are that same string, each marked for caching — the opening
 * before the marker (when the role has one), and the whole prompt — so a turn whose live part changed
 * still reads the opening, and a turn where nothing changed reads it all. Pure.
 */
export function systemForCall(system: string, cacheOn: boolean): string | SystemBlock[] {
    const plain = stripCacheCut(system);
    if (!cacheOn || plain.length < MIN_CACHE_CHARS) return plain;
    const mark = { type: 'ephemeral' as const };
    const at = system.indexOf(CUT_WITH_GAP);
    const tail = at >= MIN_CACHE_CHARS ? stripCacheCut(system.slice(at + CUT_WITH_GAP.length)) : '';
    if (!tail) return [{ type: 'text', text: plain, cache_control: mark }];
    return [
        { type: 'text', text: system.slice(0, at), cache_control: mark },
        { type: 'text', text: tail, cache_control: mark },
    ];
}

type ChatMessage = { role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> };

/**
 * The conversation for one call, with its LAST message marked for caching, so the next turn (which repeats
 * all of it and adds two messages) reads it from the cache. Off: the same array, untouched. The text is
 * unchanged — a string becomes one text block holding that string. Never mutates its input. Pure.
 */
export function messagesForCall<T extends ChatMessage>(messages: T[], cacheOn: boolean): T[] {
    if (!cacheOn || !messages.length) return messages;
    const out = messages.slice();
    const last = out[out.length - 1];
    const mark = { type: 'ephemeral' as const };
    if (typeof last.content === 'string') {
        if (!last.content) return messages;
        out[out.length - 1] = { ...last, content: [{ type: 'text', text: last.content, cache_control: mark }] };
    } else if (last.content.length) {
        const blocks = last.content.slice();
        blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control: mark };
        out[out.length - 1] = { ...last, content: blocks };
    }
    return out;
}

/** Is prompt caching switched on for this role? Never throws: any failure is "off". */
export async function chatCacheOnFor(roleKey: string | null | undefined): Promise<boolean> {
    if (!roleKey) return false;
    try {
        const value = await getPlatformConfig(CONFIG_KEYS.CHAT_PROMPT_CACHE_ROLES);
        return Array.isArray(value) && value.includes(roleKey);
    } catch {
        return false;
    }
}
