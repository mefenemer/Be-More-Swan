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
 * The `system` value for one call. Off, no marker, or too short an opening: the plain string with the
 * marker removed. On: two text blocks whose texts, put together, are that same string — the first,
 * everything before the marker, marked for caching. Pure.
 */
export function systemForCall(system: string, cacheOn: boolean): string | SystemBlock[] {
    const plain = stripCacheCut(system);
    if (!cacheOn) return plain;
    const at = system.indexOf(CUT_WITH_GAP);
    if (at < MIN_CACHE_CHARS) return plain;
    const head = system.slice(0, at);
    const tail = stripCacheCut(system.slice(at + CUT_WITH_GAP.length));
    if (!tail) return plain;
    return [
        { type: 'text', text: head, cache_control: { type: 'ephemeral' } },
        { type: 'text', text: tail },
    ];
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
