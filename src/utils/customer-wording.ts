// src/utils/customer-wording.ts
// Fix pipeline #120 (prod 2026-12-01, org 41): "it sometimes mentions that a 'card' has been updated. I'm not quite
// sure what that means". "Card" is the system's name for the box with a button that comes under a reply, and the role
// prompts use it everywhere ("say the card is there to confirm"), so the model said it back to the customer: "Press
// the button on the card below", "The card below rewrites #2991 next".
//
// The shared prompt rule (CUSTOMER_WORDING_RULE) and the server's own reworded lines carry most of this. This is a
// narrow backstop, run last on every reply in the chat orchestrator: it only rewrites "card(s)" IMMEDIATELY followed by
// "below" or "above", which always means the box. Every other "card" stays (coordinator decision, review round 4 on
// #995): "£29 is taken on the card you have on file", "Put your QR code on the card", a greetings-card caption.
// Pure, no imports.

type Rule = [RegExp, string | ((...m: string[]) => string)];

/** Keeps the capital when the replaced phrase started a sentence: "The card below" → "The box below". */
function sameCase(original: string, replacement: string): string {
    return /^[A-Z]/.test(original) ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
}

const RULES: readonly Rule[] = [
    // "Press the button on the card below" / "press the “Write it” button on the card below" → "press the … button below".
    [/\b((?:press|click|tap|use|choose|pick)\s+(?:the|its|this)(?:\s+[“"][^”"\n]{1,40}[”"])?\s+button)\s+on\s+(?:the|this|that|its)\s+card\s+(below|above)\b/gi,
        (_m, lead: string, where: string) => `${lead} ${where.toLowerCase()}`],
    // "confirm on the card below" → "confirm below".
    [/\bon\s+(?:the|this|that|its)\s+cards?\s+(below|above)\b/gi, (_m, where: string) => where.toLowerCase()],
    // "The card below shows …" → "The box below shows …"; "the cards below" → "the boxes below".
    [/\b(?:the|this|that|a)\s+card\s+(below|above)\b/gi, (m: string, where: string) => sameCase(m, `${/^a\b/i.test(m) ? 'a' : 'the'} box ${where.toLowerCase()}`)],
    [/\b(?:the|these|those)\s+cards\s+(below|above)\b/gi, (m: string, where: string) => sameCase(m, `the boxes ${where.toLowerCase()}`)],
];

/** The user is talking about real cards (a gift card, a greetings card), so "the card" is their word, not ours. */
const USER_SAYS_CARD = /\bcards?\b/i;

/**
 * The reply in plain words: "card below/above" becomes "box below/above" or just "below/above". Quoted lines ("> …",
 * the proposed wording for a post or a page) are left exactly as written, and nothing changes when the user's own
 * message says "card".
 */
export function plainCardWording(content: string, opts: { userMessage?: string } = {}): string {
    if (!content || !/\bcards?\s+(?:below|above)\b/i.test(content)) return content;
    if (opts.userMessage && USER_SAYS_CARD.test(opts.userMessage)) return content;
    return content.split('\n').map((line) => {
        if (/^\s*>/.test(line)) return line;
        let out = line;
        for (const [re, to] of RULES) out = out.replace(re, to as never);
        return out;
    }).join('\n');
}
