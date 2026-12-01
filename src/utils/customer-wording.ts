// src/utils/customer-wording.ts
// Fix pipeline #120 (prod 2026-12-01, org 41): "it sometimes mentions that a 'card' has been updated. I'm not quite
// sure what that means". "Card" is the system's name for the box with a button that comes under a reply, and the role
// prompts use it everywhere ("say the card is there to confirm"), so the model said it back to the customer: "Press
// the button on the card below", "only one email per card", "The card below rewrites #2991 next".
//
// The shared prompt rule (CUSTOMER_WORDING_RULE) asks for plain words; this is the backstop, run last on every reply
// in the chat orchestrator, after every check that reads the model's own "card below" wording. Pure, no imports.

type Rule = [RegExp, string | ((...m: string[]) => string)];

/** Keeps the capital when the replaced phrase started a sentence: "The card below" → "The box below". */
function sameCase(original: string, replacement: string): string {
    return /^[A-Z]/.test(original) ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
}

const RULES: readonly Rule[] = [
    // "Press the button on the card below" / "press the “Write it” button on the card" → "press the … button below".
    [/\b((?:press|click|tap|use|choose|pick)\s+(?:the|its|this)(?:\s+[“"][^”"\n]{1,40}[”"])?\s+button)\s+on\s+(?:the|this|that|its)\s+card(?:\s+(below|above))?/gi,
        (_m, lead: string, where?: string) => `${lead} ${where ? where.toLowerCase() : 'below'}`],
    // "confirm on the card below" → "confirm below".
    [/\bon\s+(?:the|this|that|its)\s+card\s+(below|above)\b/gi, (_m, where: string) => where.toLowerCase()],
    // "approve it on the card" → "approve it below".
    [/\bon\s+(?:the|this|that|its)\s+card\b(?!['’]s)/gi, 'below'],
    // "The card below shows …" → "The box below shows …".
    [/\b(?:the|this|that)\s+card\s+(below|above)\b/gi, (m: string, where: string) => sameCase(m, `the box ${where.toLowerCase()}`)],
];

/**
 * Any other "the card" / "a card" / "the cards", but ONLY in a sentence that is plainly about the box under the reply
 * (review on PR #995): "add a new card" in billing help, "the card on file will be charged" and a greetings-card
 * caption ("Each card in our range…") are real cards and must come through unchanged.
 */
const UI_SENTENCE = /\b(?:below|above|button|press\w*|click\w*|tap|confirm\w*|approv\w*|under (?:my|this) reply)\b/i;
/** A payment or gift card, even beside "the button below" (review round 2 on #995: "add a new card to your billing"). */
const REAL_CARD = /\b(?:billing|payments?|pay|debit|credit|gift|bank card|card on file|card details|card number)\b/i;
const CATCH_ALL: readonly Rule[] = [
    [/\b(the|this|that|its|a|each|every|one|another|new|first|next|separate)\s+card\b(?!s)/gi, (_m, det: string) => `${det} box`],
    [/\b(the|these|those|two|three|several|separate|more|both)\s+cards\b/gi, (_m, det: string) => `${det} boxes`],
];

/** The user is talking about real cards (a gift card, a greetings card), so "the card" is their word, not ours. */
const USER_SAYS_CARD = /\bcards?\b/i;

/**
 * The reply in plain words: the UI word "card" becomes "box" or "below". Quoted lines ("> …", the proposed wording
 * for a post or a page) are left exactly as written, and nothing changes when the user's own message says "card".
 */
export function plainCardWording(content: string, opts: { userMessage?: string } = {}): string {
    if (!content || !/\bcards?\b/i.test(content)) return content;
    if (opts.userMessage && USER_SAYS_CARD.test(opts.userMessage)) return content;
    return content.split('\n').map((line) => {
        if (/^\s*>/.test(line)) return line;
        return line.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|approx|vs|Mr|Mrs|Ms|Dr|St|No)\.)\s+/i).map((sentence) => {
            let out = sentence;
            for (const [re, to] of RULES) out = out.replace(re, to as never);
            if (UI_SENTENCE.test(sentence) && !REAL_CARD.test(sentence)) for (const [re, to] of CATCH_ALL) out = out.replace(re, to as never);
            return out;
        }).join(' ');
    }).join('\n');
}
