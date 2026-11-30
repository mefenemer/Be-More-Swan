// src/utils/report-sent-claim.ts
// A chat reply must never say a report, idea or ticket has gone to Be More Swan unless the user pressed
// "Send" on its card. Only that click sends it (mentor-apply.js support()).
//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Prod 2026-11-29 (org 37, Video Producer, session 215): the owner asked for three bug reports and a
// feature request. Every reply described the report card in prose, with no card. After the owner
// typed "confirmed", the model said "The report is on its way to the Be More Swan team". Nothing reached
// issue_reports or feature_requests. PR #951 catches the prose shapes seen that day; this catches the
// claim. Pure.
//
// ── Narrow on purpose (review of #960) ───────────────────────────────────────────────────────────
// Assistants name "Be More Swan" all the time, and "report", "requests" and "sent" are everyday words
// (review requests, monthly reports, content ideas). So the check runs only in a chat about a report to us
// (reportTalk), a sentence must name the report or us beside the claim, and only the claiming sentences are
// taken out — the rest of the reply stays.

/** A chat about a report to Be More Swan: the user's message or a recent turn, or a report card in the chat. */
// The team phrases name Be More Swan: "tell the team the shoot moved", "send it to the team in Team Chat" and "our support
// team is overwhelmed" are about the user's own staff (review of #960).
const REPORT_TALK = /\b(?:bug reports?|report (?:a|this|that|it|the) (?:bug|problem|issue|fault)|report (?:it|this|that) to Be More Swan|raise (?:a|an|it|this|that|them)\b[^.\n]{0,40}\b(?:bug|issue report|ticket|feature request|with Be More Swan)|feature requests?|support ticket|issue report|Be More Swan(?:'s)? (?:team|support|developers)|send (?:it|this|that|them) to Be More Swan|tell Be More Swan)\b/i;

// `cardRecent`: a report card among the last six rows. An old card doesn't make every later turn a report chat.
export function reportTalk(o: { typed: string; history: { content?: string | null }[]; cardRecent: boolean }): boolean {
    if (o.cardRecent || REPORT_TALK.test(o.typed)) return true;
    // The last six rows: the offer ("I'll only raise it once you confirm") and the "confirmed" before the claim.
    return o.history.slice(-6).some((m) => typeof m.content === 'string' && REPORT_TALK.test(m.content));
}

/** A claim, in one sentence, that something went: "has been sent", "I've raised", "on its way", "went to", "is with". */
const SENT = String.raw`(?:sent|raised|logged|filed|submitted|passed on|passed along|forwarded|reported|recorded|lodged|flagged)`;
const CLAIM = new RegExp([
    String.raw`\b(?:has been|have been|was|were|is now|are now|(?:it|that|they)(?:'|’)s been|got)\s+(?:just\s+)?${SENT}\b`,
    String.raw`\b(?:I(?:'|’)?ve|I have|I)\s+(?:just\s+|now\s+)?(?:${SENT}|sent|passed (?:it|them|that|this|those) (?:on|along)|let\b[^.!?\n]{0,30}\bknow|told)\b`,
    String.raw`\bon (?:its|their) way\b`,
    String.raw`\b(?:went|gone|has gone|have gone)\s+(?:off\s+)?to\b`,
    String.raw`\b(?:is|are|it(?:'|’)s|that(?:'|’)s|they(?:'|’)re)\s+(?:now\s+)?with (?:the )?(?:Be More Swan|support|development|product|team)\b`,
    String.raw`\b(?:it(?:'|’)s|they(?:'|’)re|is|are)\s+(?:now\s+)?on (?:the )?(?:Be More Swan|team)\b[^.!?\n]{0,30}\blist\b`,
    String.raw`\b(?:has|have) been received\b`,
    String.raw`\bBe More Swan (?:now\s+)?(?:has|have) (?:it|them|your)\b`,
    String.raw`\bteam (?:has|have) (?:it|them|received|got)\b`,
    // "Sent to support.", "Thanks! Reported to Be More Swan." — at the start of the sentence, so "Bug reports are sent to the
    // developers" (how it works) is not one.
    String.raw`^(?:(?:done|ok|okay|thanks|great|all)[\s,.!—–-]*)?(?:sent|reported|raised|logged|submitted|passed on)\s+to\b`,
].join('|'), 'i');

/** …about the report or us: the sentence names one. "Feature requests are logged on the roadmap" has no claim verb. */
// No bare "it"/"them": "I've sent it to the team in Team Chat" is not about us (review of #960).
const ABOUT = /\b(?:Be More Swan|bug|bugs|bug reports?|reports?|feature requests?|ticket|tickets|developers|(?:to|with) support)\b/i;

/** In the same sentence, an offer, a condition, a question, or a denial of the claim itself — not a claim. */
const NOT_A_CLAIM = new RegExp([
    String.raw`\b(?:I(?:'|’)ll|I will|I can(?!(?:'|’)t|not)|I could|I(?:'|’)d|I would|shall I|want me to|like me to|ready to)\b`,
    String.raw`\b(?:once|when|after|if|as soon as|until|unless) you\b`,
    // The denial is next to the verb ("hasn't been sent", "nothing has been raised"), not anywhere in the sentence:
    // "It's been sent to Be More Swan, nothing else needed from you" is still a claim.
    String.raw`\b(?:not|never|hasn(?:'|’)t|haven(?:'|’)t|wasn(?:'|’)t|weren(?:'|’)t|isn(?:'|’)t|aren(?:'|’)t|didn(?:'|’)t|yet to)\b(?:\s+\w+){0,2}?\s+(?:been\s+)?(?:${SENT}|sent|gone|went)\b`,
    String.raw`\bnothing\s+(?:has|have|was|is)\s+(?:been\s+)?(?:${SENT}|sent|gone)\b`,
    String.raw`\?\s*$`,
].join('|'), 'i');

/** The sentences of a reply, split after . ! ? and at new lines. */
function sentences(content: string): string[] {
    return content.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** A sentence that is only the claim: "Sent!", "Done — reported.", "All sent." (in a report chat, that is the report). */
const BARE = /^(?:(?:done|ok|okay|great|all)[\s,.!—–-]*)?(?:sent|reported|raised|logged|submitted)[!.]*$/i;

function claimingSentences(content: string): string[] {
    return sentences(content).filter((x) => BARE.test(x) || (CLAIM.test(x) && ABOUT.test(x) && !NOT_A_CLAIM.test(x)));
}

/** True when some sentence says a report went to us. Only meaningful where reportTalk is true. */
export function replyClaimsReportSent(content: string): boolean {
    return claimingSentences(content).length > 0;
}

export const SUPPORT_CARD_TYPE = 'mentor_support_request';
export type ReportCardState = 'none' | 'sent' | 'unanswered' | 'declined' | 'unknown';

/**
 * The latest report card in this chat (the orchestrator reads it from the whole chat, not the 20-row history): 'sent'
 * (the user pressed Send and it went through), 'unanswered' (still waiting for a click — nothing has gone), 'declined'
 * (Don't send, or it failed), or 'none'. 'unknown' is the orchestrator's own: the read failed.
 * The click saves its answer at once, long before the user can type the next message, so "unanswered" is not a race.
 */
export function reportCardState(latestCard: unknown): ReportCardState {
    const ui = latestCard as { type?: unknown; outcome?: { status?: unknown } } | null;
    if (!ui || typeof ui !== 'object' || ui.type !== SUPPORT_CARD_TYPE) return 'none';
    const s = ui.outcome?.status;
    return s === 'applied' ? 'sent' : s === undefined || s === null ? 'unanswered' : 'declined';
}

export const REPORT_NOT_SENT_NOTE = '(Nothing has been sent to the Be More Swan team. A report only goes when you press “Send report” on its card, and no card came with this reply. Ask me again and I’ll put it here for you to send.)';
export const REPORT_CARD_WAITING_NOTE = 'Nothing has been sent yet: it goes to the Be More Swan team when you press “Send report” on the card above.';
export const REPORT_CARD_READY_NOTE = 'Nothing goes to the Be More Swan team until you press “Send report” on the card below.';

/** The reply without its claiming sentences (by position, line by line), with `note` added. Paragraphs stay. */
function withoutClaims(content: string, note: string): string {
    const isClaim = (x: string) => BARE.test(x) || (CLAIM.test(x) && ABOUT.test(x) && !NOT_A_CLAIM.test(x));
    const out = content.split('\n')
        .map((line) => line.split(/(?<=[.!?])\s+/).filter((x) => !isClaim(x.trim())).join(' ').trim())
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return out ? `${out}\n\n${note}` : note;
}

/**
 * The reply to show. Runs only in a chat about a report (reportTalk). The claiming sentences are taken out, and:
 * - with the report card under it: a line saying to press Send on it;
 * - the latest card still waits for its click: a line saying to press Send on the card above (FR#71 shape: card shown,
 *   user typed "confirmed", model said "sent" — review of #960);
 * - no card, or it was declined: a line saying nothing was sent.
 * Kept as written when the latest card was sent, or its state couldn't be read.
 */
export function reportClaimReply(content: string, o: { talk: boolean; hasSupportCard: boolean; state: ReportCardState }): string {
    if (!o.talk || !replyClaimsReportSent(content)) return content;
    if (o.hasSupportCard) return withoutClaims(content, REPORT_CARD_READY_NOTE);
    if (o.state === 'sent' || o.state === 'unknown') return content;
    if (o.state === 'unanswered') return withoutClaims(content, REPORT_CARD_WAITING_NOTE);
    return withoutClaims(content, REPORT_NOT_SENT_NOTE);
}

/** Whether to ask the model once more for the card: it said a report was sent, with no card, and none is waiting or sent. */
export function reportClaimNeedsCard(content: string, o: { talk: boolean; uiElement: unknown; state: ReportCardState }): boolean {
    return o.talk && !o.uiElement && (o.state === 'none' || o.state === 'declined') && replyClaimsReportSent(content);
}

/** The one follow-up turn sent when reportClaimNeedsCard: model-only, never stored or shown. Neutral on whether one was asked for. */
export const REPORT_CARD_RETRY = '[Check from the system, not the user] Your reply above says something was sent, raised or logged with Be More Swan. Nothing was: a message cannot send anything, and only the user\'s click on a mentor_support_request card does. If the user asked you to send a report, idea or request and agreed to it, send your reply again as the JSON object your instructions describe, with that card in "uiElement" and words saying it is ready to send, never that it was sent. Otherwise send {"reply": "<your reply, without saying anything was sent>", "uiElement": null}.';
