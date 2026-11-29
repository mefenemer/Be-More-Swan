// src/utils/report-sent-claim.ts
// A chat reply must never say a report, idea or ticket has gone to Be More Swan unless the user pressed
// "Send" on its card. Only that click sends it (mentor-apply.js support()).
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Prod 2026-11-29 (org 37, Video Producer, session 215): the owner asked for three bug reports and a
// feature request. Every reply described the report card in prose, with no card. After the owner
// typed "confirmed", the model said the report was on its way. Nothing reached issue_reports or
// feature_requests. PR #951 catches the prose shapes seen that day. This catches the CLAIM itself,
// however the reply is worded, so a missed shape can't tell the user something was sent. Pure.

/** Words that say something was sent, raised or logged. The sentence needs STRONG or WEAK below too. */
const SENT_CLAIM = new RegExp([
    // "Your bug report has been sent", "the idea was passed on", "all four reports are logged"
    /\b(?:has been|have been|was|were|is now|are now|is|are|got|been)\s+(?:sent|raised|logged|filed|submitted|passed on|passed along|forwarded|reported|recorded|lodged|flagged)\b/.source,
    // "I've sent it to the team", "I have raised the bug", "I logged all four"
    /\b(?:I(?:'|’)?ve|I have|I)\s+(?:just\s+)?(?:sent|raised|logged|filed|submitted|passed|forwarded|reported|flagged|lodged)\b/.source,
    // "It's on its way", "they're on their way to Be More Swan"
    /\bon (?:its|their) way\b/.source,
    // "The team has it", "the Be More Swan team has received your report"
    /\bteam (?:has|have) (?:it|them|received|got)\b/.source,
    // "Sent to the team"
    /\b(?:sent|submitted|raised|logged|passed on) to (?:the )?(?:Be More Swan|team|support|developers)\b/.source,
].join('|'), 'i');

/**
 * …about a report to Be More Swan. Narrow on purpose: "The pricing issue was raised by Sam" in meeting minutes,
 * "your post about bed bugs is on its way", "Your post was sent to LinkedIn" and "I've passed it on to the team"
 * (the user's own team) are not reports to us. Prod 2026-11-29: "The report is on its way to the Be More Swan team".
 * A sentence counts when it names us (STRONG), or names a report or the team (WEAK) in a reply that names us
 * elsewhere — "Thanks. It's on its way to the team." after a line about Be More Swan.
 */
const STRONG = /\b(?:Be More Swan|bug reports?|feature requests?|developers|(?:support|product|development) team|(?:to|with) support)\b/i;
const WEAK = /\b(?:reports?|tickets?|requests?|ideas?|issues?|feedback|suggestions?|team|all (?:three|four|five|of them))\b/i;

/** In the same sentence, these make it an offer, a condition or a denial — not a claim. */
const NOT_A_CLAIM = new RegExp([
    /\b(?:I(?:'|’)ll|I will|I can(?!(?:'|’)t|not)|I could|I(?:'|’)d|I would|shall I|want me to|like me to|ready to)\b/.source,
    /\b(?:once|when|after|if|as soon as|until|unless) you\b/.source,
    /\b(?:not|never|nothing|hasn(?:'|’)t|haven(?:'|’)t|wasn(?:'|’)t|weren(?:'|’)t|isn(?:'|’)t|aren(?:'|’)t|didn(?:'|’)t|no longer|yet to)\b/.source,
    /\?\s*$/.source,
].join('|'), 'i');

/** The sentences of a reply, each with its ending punctuation, split on . ! ? and new lines. */
function sentences(content: string): string[] {
    return content.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** True when the reply is about a report to us and some sentence says it went, not as an offer, condition or denial. */
export function replyClaimsReportSent(content: string): boolean {
    if (!STRONG.test(content)) return false;
    return sentences(content).some((s) => SENT_CLAIM.test(s) && (STRONG.test(s) || WEAK.test(s)) && !NOT_A_CLAIM.test(s));
}

export const SUPPORT_CARD_TYPE = 'mentor_support_request';

/**
 * Whether the latest report card in this chat was sent: the user pressed "Send" and it went through
 * (its saved outcome is 'applied'). Then "your report has been sent" is true. A card that was declined,
 * failed or never answered, or no card at all, backs nothing.
 *
 * Only the LATEST card counts. If the user sent one earlier and asks for another, the model's "sent" for
 * the new one passes too. The common case — no card at all, as on 2026-11-29 — is caught.
 */
export function latestReportCardSent(history: { role: string; uiElementJson: unknown }[]): boolean {
    for (let i = history.length - 1; i >= 0; i--) {
        const ui = history[i].role === 'assistant' ? history[i].uiElementJson as { type?: unknown; outcome?: { status?: unknown } } | null : null;
        if (ui && typeof ui === 'object' && ui.type === SUPPORT_CARD_TYPE) return ui.outcome?.status === 'applied';
    }
    return false;
}

export const REPORT_NOT_SENT_REPLY = 'Nothing has been sent to the Be More Swan team yet. A report only goes when you press “Send report” on its card, and no card came with this reply. Ask me again and I’ll put it here for you to send.';
export const REPORT_CARD_READY_REPLY = 'Here it is — nothing goes to the Be More Swan team until you press “Send report” on the card below.';

/**
 * The reply to show. With a report card under it, a "sent" claim becomes "press Send on the card".
 * Without one, it is replaced unless the latest report card in the chat really was sent.
 */
export function reportClaimReply(content: string, o: { hasSupportCard: boolean; latestSent: boolean }): string {
    if (!replyClaimsReportSent(content)) return content;
    if (o.hasSupportCard) return REPORT_CARD_READY_REPLY;
    return o.latestSent ? content : REPORT_NOT_SENT_REPLY;
}

/** Whether to ask the model once more for the card: it said a report was sent, with no card, and none was. */
export function reportClaimNeedsCard(content: string, o: { uiElement: unknown; latestSent: boolean }): boolean {
    return !o.uiElement && !o.latestSent && replyClaimsReportSent(content);
}

/** The one follow-up turn sent when reportClaimNeedsCard: model-only, never stored or shown. */
export const REPORT_CARD_RETRY = '[Check from the system, not the user] Your reply above says a report, idea or request was sent to Be More Swan. Nothing was sent: a message cannot send anything. Only the user\'s click on the mentor_support_request card sends it, and no card came with your reply. Send your reply again as the JSON object your instructions describe, with that card in "uiElement" — {"reply": "<words saying it is ready to send, never that it was sent>", "uiElement": {"type": "mentor_support_request", ...}}. If the user has not asked for a report after all, send {"reply": "<your words, without saying anything was sent>", "uiElement": null}.';
