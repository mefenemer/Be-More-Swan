// src/utils/design-start-claim.ts
// The Brand Designer must never say a design is starting unless this reply started one. Only a
// visual_brief_proposal with "go": true does that (brief-from-chat.ts).
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Fix pipeline #139 (prod 2026-12-29, org 40, chat 310): "I'm starting your new A4 handout now", "I'm sending it now
// … It should show up under Being made", "is going through with this message", "is attached to this message" — six
// replies in a row, every one with no card, so nothing was ever made. The missing-card check (confirm-card-reply.ts)
// looks for "the card below" and matched none of them: no ask-again, no note, no [card-dropped] row. Pure.
//
// Brand Designer only: "I'm making …" and "it starts now" are everyday words on the other routes.

const CLAIM = new RegExp([
    // "I'm starting your new handout now", "I'm sending it now", "I'm making it"
    String.raw`\bI(?:'|’)?m\s+(?:now\s+|just\s+)?(?:starting|sending|making|creating|building|designing|drawing|submitting|kicking off)\b`,
    String.raw`\bI am\s+(?:now\s+|just\s+)?(?:starting|sending|making|creating|building|designing|drawing|submitting)\b`,
    String.raw`\bI(?:(?:'|’)ve| have)\s+(?:now\s+|just\s+)?(?:started|sent|submitted|kicked off)\b`,
    // "Your handout is starting now", "This starts now", "It's being made now"
    String.raw`\b(?:is|are|it(?:'|’)s)\s+(?:now\s+)?(?:starting|being made|being drawn|being designed|under way|underway|on its way)\b`,
    String.raw`\bstarts\s+(?:right\s+)?(?:now|straight away)\b`,
    // "is going through with this message", "is attached to this message", "It's below now"
    String.raw`\bgoing through\s+(?:now|with this)\b`,
    String.raw`\b(?:is|are|it(?:'|’)s)\s+(?:now\s+)?attached to this\b`,
    String.raw`\b(?:it(?:'|’)s|it is|(?:brief|design|flyer|handout|poster)\s+is)\s+(?:now\s+)?below\b`,
    // "It should appear under Being made", "The editor will open with your design"
    String.raw`\b(?:will|should)\s+(?:now\s+|then\s+|also\s+)?(?:appear|show up|show|be)\s+(?:shortly\s+)?(?:under|in|on)\s+["'“‘]?Being made\b`,
    String.raw`\beditor will (?:now\s+)?open\b`,
].join('|'), 'i');

// The sentence names a design. Or it says only "it" or "this", and the reply around it is about a design and not about a
// report: "I'm making sure your colours match" and "I've sent your report" are not design starts (review of #1164).
const DESIGN = /\b(?:designs?|handouts?|flyers?|posters?|briefs?|leaflets?|banners?|pictures?|images?|graphics?)\b/i;
const IT = /\b(?:it|this)\b/i;
const REPORT = /\b(?:reports?|bugs?|tickets?|feature requests?|support|Be More Swan)\b/i;

/** An offer, a condition, a question or a denial: not a claim. */
const NOT_A_CLAIM = new RegExp([
    String.raw`\b(?:once|when|after|if|as soon as|until|unless|before) (?:you|your|I have|it(?:'|’)s ready)\b`,
    String.raw`\b(?:shall I|want me to|like me to|would you like)\b`,
    // The denial sits beside the verb, so "I'm sending it now, nothing else is needed" is still a claim.
    String.raw`\b(?:never|not|didn(?:'|’)t|hasn(?:'|’)t|haven(?:'|’)t|wasn(?:'|’)t|isn(?:'|’)t|hadn(?:'|’)t)\s+(?:\w+\s+){0,2}?(?:sen[dt]|start(?:ed|ing)?|made|making|being|gone|going|went|under\s*way|below|attached)\b`,
    // About an earlier message: "My last message said it was starting".
    String.raw`\b(?:last|earlier|previous) (?:\w+ )?(?:messages?|repl(?:y|ies)) said\b`,
    // "I'm making sure …", "I'm starting with your colours", "I'm sending you three quick questions about the flyer".
    String.raw`\b(?:making sure|making certain|starting (?:with|from|by)\b|(?:sending|sent)\b[^.!?\n]{0,30}\bquestions?\b)`,
    // Making something else for one: "I'm creating a list of ideas for your flyer", "I'm making the headline bigger on your flyer".
    String.raw`\b(?:making|creating|building|designing|drawing)\s+(?:(?!(?:it|this|designs?|handouts?|flyers?|posters?|briefs?|leaflets?|banners?|pictures?|images?|graphics?)\b)[\w'’-]+\s+){1,7}?(?:for|on|of|about)\b`,
    String.raw`\?\s*$`,
].join('|'), 'i');

const isClaim = (s: string, reply: string): boolean => CLAIM.test(s) && !NOT_A_CLAIM.test(s) && !REPORT.test(s)
    && (DESIGN.test(s) || (IT.test(s) && DESIGN.test(reply) && !REPORT.test(reply)));
const SPLIT = /(?<=[.!?])\s+/;

/** True when some sentence says a design is starting, on its way or there to see. */
export function replyClaimsDesignStart(content: string): boolean {
    return content.split('\n').some((line) => line.split(SPLIT).some((s) => isClaim(s.trim(), content)));
}

export const DESIGN_NOT_STARTED_NOTE = 'Your design has not started: my request to start it didn’t go through, so nothing has been made and nothing was used. Say “try again” and I’ll send it.';
export const DESIGN_WAITING_NOTE = 'Nothing is made until you press the button below.';

/** The reply without the sentences that claim a start, and a line that says what is true. */
export function withoutDesignStartClaims(content: string, note: string | null): string {
    const kept = content.split('\n')
        .map((line) => line.split(SPLIT).filter((s) => !isClaim(s.trim(), content)).join(' ').trim())
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return [kept, note].filter(Boolean).join('\n\n');
}

/** The one follow-up turn sent when a reply claims a start and carries no card: model-only, never stored or shown. */
export const DESIGN_START_RETRY = '[Check from the system, not the user] Your reply above says a design is starting, being sent or there to see, but "uiElement" was empty, so nothing started and the user will see nothing. Words cannot start a design: only a visual_brief_proposal with "go": true in "uiElement" does. If the user asked for a new design, send your reply again as the JSON object your instructions describe with that proposal in "uiElement", carrying ALL the words they asked for. If they asked for a change to a design already made, use the card for that change. If the design they mean had already started (an earlier reply is marked as sent with a design_started card, and they have not asked for a new one since), do NOT send another: send {"reply": "<your reply, without saying anything is starting now>", "uiElement": null}.';
