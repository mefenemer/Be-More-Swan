// src/utils/confirm-card-reply.ts
// The words beside a confirm card must never say the change has happened — only the card's click
// does that.

//
// ── Why ──────────────────────────────────────────────────────────────────────────────────────────
// Every card's prompt says "never say it HAS changed — say the card is there to confirm", and the
// first live turns on staging (2026-10-22) ignored it three times in four: "Schedule updated to
// Tuesdays and Thursdays", "I'll write like that", and — over a card the server had REFUSED because
// Facebook was not connected — "I'll stop drafting for Facebook from now on". A prompt cannot hold
// this line, so the server does: a refused card gets a reply that says so, and a live card's reply
// that claims the change is replaced with one that does not. A reply that only offers the card
// ("Goal card is ready to confirm.") is kept as written.

import { parseModelJson } from './model-json';

/** Words that report a change as made or promise to make it — what only the click may do. */
// "I'll set that up as a rule across your whole team" over a rule card got through (staging 2026-11-11, FR#10):
// set / make / remove / delete joined the I'll and I will lists.
const CLAIMS = /\b(updated|changed|saved|switched|stopped|started|added|removed|approved|declined|turned (on|off)|set up|all set|done)\b|\bI(?:'|’)?ll (stop|start|write|post|switch|turn|add|change|update|save|keep|use|draft|set|make|remove|delete)\b|\bI will (stop|start|write|post|switch|turn|add|change|update|save|keep|use|draft|set|make|remove|delete)\b|\bI(?:'|’)?ve (stopped|started|written|switched|turned|added|changed|updated|saved|set)\b/i;

/** The reply beside a confirm card when the model's own words claimed the change (#120: no "card"). */
export const CONFIRM_BELOW_REPLY = 'Here it is — nothing changes until you press the button below.';

export function replyClaimsChange(content: string): boolean {
    return CLAIMS.test(content);
}

/**
 * The reply to show with a confirm card. `blocked` is the card's own refusal (null when its button
 * is live); `settled` cards are history and keep their words.
 */
export function confirmCardReply(content: string, card: { blocked?: unknown; settled?: unknown } | null | undefined): string {
    if (!card || card.settled) return content;
    if (typeof card.blocked === 'string' && card.blocked) {
        return 'I can’t do that as asked — the message below says why. Nothing has changed.';
    }
    return replyClaimsChange(content) ? CONFIRM_BELOW_REPLY : content;
}

/**
 * A "[Card: …]" line the model wrote as text where a card should be (Fix pipeline #58). Three Mentor replies
 * in one chat ended that way, so the user read "[Card: …]" and saw no card. It is taken out of what is
 * shown, and counts as pointing at a card.
 */
// Also the "[Sent with this reply: …]" history line (mentor-card-outcome.ts cardSentLine, Fix pipeline #61) copied as text.
const CARD_PLACEHOLDER_SOURCE = /\[\s*(?:card(?: under this reply)?|sent with this reply)\s*:[^\]\n]{0,400}\]?/.source;
const CARD_PLACEHOLDER_LINES = new RegExp(`\\n*[ \\t]*${CARD_PLACEHOLDER_SOURCE}[ \\t]*`, 'gi');
export function withoutCardPlaceholder(content: string): string {
    const out = content.replace(CARD_PLACEHOLDER_LINES, '').replace(/\n{3,}/g, '\n\n').trim();
    return out === content.trim() ? content : out;
}

/**
 * A reply that points at a card when none came with it (Business Mentor rubric W6, staging
 * 2026-10-26: "I've added a card that looks up the up-to-date rules" over no card at all). The prompt
 * can't hold this either, so the server says so plainly beside the reply.
 */
const POINTS_AT_CARD = new RegExp([
    // "prepared/created/made/set up/queued" too (staging 2026-11-17, Minute Taker run B: "I've prepared a card to add …
    // Nothing changes until you confirm it on the card" over no card).
    /\b(?:I(?:'|’)?ve|I have)\s+(?:added|included|attached|drafted|put|prepared|created|made|set up|queued)\b[^.\n]{0,40}\bcard\b/.source,
    /\b(?:confirm|approve|accept|save|check)\b[^.\n]{0,24}\bon the card\b/.source,
    /\bcard\s+(?:below|above|here)\b/.source,
    // "The card is below this time", "this time the card really is below" (prod 2026-11-07, org 40).
    /\bcard\s+(?:is|really is|should be|will be)\s+(?:below|above|here)\b/.source,
    /\b(?:the|a|this)\s+card\s+(?:that|which)\b/.source,
    /\bbelow is a card\b/.source,
    // "Here's the card to confirm" over no card (issue #51, Video Producer, prod 2026-11-12).
    /\bhere(?:'|’)?s (?:the|a|your) card\b/.source,
    /\bthe card to (?:confirm|approve|send|check|accept)\b/.source,
    // Without the word "card" (review round 3 on #995): CUSTOMER_WORDING_RULE has the model say "Press Save below",
    // "press the button below", "Click Approve below", so these must count too or #33/#39/#58 come back. Not "click
    // the link below" or "press … the steps below": those point at text in the reply, and neither does "Click on any of the ideas below" (review round 4). Only "below": "press Send report above" can mean a box in an earlier message.
    /\b(?:press|click|tap|hit)\b(?![^.\n]{0,40}\b(?:links?|steps?|lists?|ideas?|options?|questions?|headlines?|examples?|suggestions?|items?|topics?|choices?|posts?|articles?|one of|any of|each of|some of)\b)[^.\n]{0,40}\bbelow\b/.source,
    /\bthe (?:box|button) below\b/.source,
    /\btap (?:the|an?) (?:button|answer) below\b/.source,
    // "Here it is now, and nothing is saved until you confirm on it" over no card (prod 2026-11-07, org 40).
    /\bhere it is now\b[^\n]{0,80}\bconfirm\b/.source,
    // Without the word "card" (prod 2026-10-26: "I've put that change below for you to approve" over no card).
    /\b(?:I(?:'|’)?ve|I have)\s+(?:put|placed|attached|left|queued)\b[^.\n]{0,40}\b(?:below|above)\b/.source,
    /\b(?:below|above) for you to (?:approve|confirm|save|accept|review)\b/.source,
    /\b(?:the|that|this) (?:change|suggestion|update) (?:below|above)\b/.source,
    /\b(?:approve|confirm|save|accept) (?:it|that|this|them) (?:below|above)\b/.source,
    // Fix pipeline #58 (prod 2026-11-14, org 40, Business Mentor): "Sorry … Here it is now, below this message."
    /\bhere it is(?: now)?,? (?:just )?(?:below|above)\b/.source,
    // …ending in a bracketed "[Card: Update the Blog Writing Assistant's topics…]" written as TEXT, the shape
    // of the "[Card under this reply: …]" line the history shows under earlier cards. That is never a card.
    CARD_PLACEHOLDER_SOURCE,
    // The report card described in prose (prod 2026-11-29, org 37, Video Producer): "Here's what will be sent to
    // the Be More Swan team … Only your click sends it." and its fields written as text lines
    // ("_report: summary → …", "_report: destination → issue"). Three bugs and a feature request were "confirmed"
    // and never sent.
    /\bonly your click (?:sends|raises|submits) it\b/.source,
    // Only "…to the Be More Swan team / support": the email routes honestly preview "here's what will be sent to your list".
    /\bhere(?:'|’)?s what will be (?:sent|raised|submitted) to (?:the )?(?:Be More Swan|support)\b/.source,
    // Only the card's own field names, so a markdown italic line ("_Tip: hook → problem_") is not one.
    /(?:^|\n)[ \t]*_[a-z]+(?:_[a-z]+)*:[ \t]*(?:summary|destination|subject|description|topic)[ \t]*→/.source,
].join('|'), 'i');

// Fix pipeline #120 (prod 2026-12-01, org 41): customers don't know what a "card" is. Plain words in every line
// the server writes; the model's own words go through plainCardWording (customer-wording.ts).
export const NO_CARD_NOTE = '(The button for this didn’t come through with this reply. Ask me again and I’ll add it.)';

/**
 * An OFFER of a card, not a claim of one (Fix pipeline #33/#36, prod 2026-11-10): "tell me which one
 * and I'll put it on a card that shows every word", "just tell me … and I'll put a card here". The
 * note was added to those, so a correct reply read as a fault. A match counts as an offer when, in
 * the same sentence and BEFORE it, the reply says what it will/can do. "I can't see #118's text, so
 * the card below asks…" is still a claim, and so is "Approve the card below and I'll do the rest".
 */
const OFFER_BEFORE = /\b(?:I(?:'|’)ll|I will|I can(?!(?:'|’)t|not)|I could|I(?:'|’)d|I would|shall I|want me to|like me to)\b/i;
const POINTS_AT_CARD_ALL = new RegExp(POINTS_AT_CARD.source, 'gi');

/**
 * Fix pipeline #124 (prod 2026-12-03, org 40, Lead Generator chat 244): since #120 the model is told never to say
 * "card" to a customer, so a lost card now reads "Here's Mental Health Connecticut scored below as a warm lead",
 * "They're below now", "Below is a rewrite for #2889", "The draft below opens…". None matched POINTS_AT_CARD, so four
 * lost cards in one chat got no ask-again, no note and no [card-dropped] row. These count only when the reply does
 * not set the thing out itself: not when the sentence ends in a colon ("Below are three ideas:") or the next line is
 * a quote or a list ("The message below is warmer." then "> Hi MHC…").
 */
const POINTS_BELOW = new RegExp([
    // Only at the start of a sentence or line (review of #1058): "The figure below is a rough guide" is not one.
    /(?<=(?:^|[.!?\n])[ \t*_]*)below (?:is|are) (?:a|an|the|your|my|this|these)\b/.source,
    /\b(?:scored|drafted|rewritten|shown|listed)\s+(?:it\s+|them\s+)?below\b/.source,
    /\b(?:they(?:'|’)re|it(?:'|’)s|they are|it is)\s+(?:all\s+|just\s+)?below(?:\s+now)?(?=\s*[.!])/.source,
    // Fix pipeline #139 (prod 2026-12-29, org 40, Brand Designer): "The report is below, and it goes to the Be More Swan
    // team when you press the button to send it" over no report card, twice.
    /\b(?:the|your|this)\s+(?:bug\s+|issue\s+)?(?:report|ticket|request|brief)\s+is\s+(?:now\s+|just\s+)?(?:below|ready (?:to send|for you to send))\b/.source,
    /\b(?:the|your|this|that|these|those)\s+(?:leads?|drafts?|emails?|rewrites?|batch|search(?:es)?|version|message|reply)\s+below\b/.source,
].join('|'), 'gi');

/** The reply sets out what follows itself: the sentence ends in a colon, or the next line is a quote or a list. */
function setOutInline(content: string, from: number): boolean {
    const rest = content.slice(from);
    const end = rest.search(/[.!?:\n]/);
    if (end === -1) return false;
    if (rest[end] === ':') return true;
    const next = rest.slice(end + 1).split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
    // A quote, list, table, heading or code block. Not a bold line: #124's "**Why warm rather than hot:**" followed a lost card.
    return /^(?:>|[-*•]\s|\d+[.)]\s|\||#{1,6}\s|```)/.test(next);
}

/** Said in the same sentence, before the match, the reply is offering ("I'll put it below"), not claiming. */
function offeredBefore(content: string, index: number): boolean {
    const upTo = content.slice(0, index);
    // A colon or semicolon ends the clause too (Fix pipeline #58): "What I can do is look it up: the card
    // below runs a background search" is a claim of a card, not an offer — the "I can" is a different clause.
    const sentenceStart = Math.max(upTo.lastIndexOf('.'), upTo.lastIndexOf('!'), upTo.lastIndexOf('?'), upTo.lastIndexOf('\n'), upTo.lastIndexOf(':'), upTo.lastIndexOf(';')) + 1;
    return OFFER_BEFORE.test(upTo.slice(sentenceStart));
}

export function replyPointsAtCard(content: string): boolean {
    for (const m of content.matchAll(POINTS_AT_CARD_ALL)) {
        if (!offeredBefore(content, m.index ?? 0)) return true;
    }
    for (const m of content.matchAll(POINTS_BELOW)) {
        const at = m.index ?? 0;
        if (!offeredBefore(content, at) && !setOutInline(content, at + m[0].length)) return true;
    }
    return false;
}

/** The reply, with NO_CARD_NOTE added when it points at a card that isn't there. */
export function missingCardReply(content: string, hasCard: boolean): string {
    // A "[Card: …]" line never stays in what is shown, card or not (#58).
    const shown = withoutCardPlaceholder(content);
    if (hasCard || !replyPointsAtCard(content) || shown.includes(NO_CARD_NOTE)) return shown;
    return `${shown}\n\n${NO_CARD_NOTE}`;
}

/**
 * Issue #39 (prod 2026-11-11, org 41, Website Assistant session 114): 6 of ~40 replies came back as
 * plain prose — no JSON envelope at all — saying "The card below opens My Content…" over nothing, and
 * the next turn the same model sent the card fine. The history shows the model only the PROSE of its
 * earlier replies (never the envelope), so now and then it answers in that shape. Every [card-dropped]
 * row read that day was 'reply was prose, not JSON'. So a structured route's reply that is prose,
 * carries no card and points at one is asked for once more, as JSON (chat-orchestrator.ts). Pure.
 */
export function proseReplyLostItsCard(raw: string, parsed: { content: string; uiElement: unknown }): boolean {
    if (parsed.uiElement) return false;
    if (raw.trimStart().startsWith('{') || /"(?:reply|uiElement)"\s*:/.test(raw)) {
        // Fix pipeline #124: a WHOLE JSON reply with "uiElement": null that points at a card lost it just the same,
        // so it is asked again too. A broken JSON attempt is not (it has its own fallback in parseStructuredReply).
        // Only when the model sent NO card: one the route refused is not fixed by asking again.
        const whole = parseModelJson<{ reply?: unknown; uiElement?: unknown }>(raw);
        // Fix pipeline #125: prose then an EMPTY envelope — the reply is the prose (parsed.content), so that is what is read.
        return !!whole && typeof whole.reply === 'string' && whole.uiElement == null && replyPointsAtCard(whole.reply.trim() || parsed.content);
    }
    return replyPointsAtCard(parsed.content);
}
/**
 * Minute Taker run B/C (staging 2026-11-17): on a route whose instructions say EVERY reply is one JSON object,
 * a reply that is plain text — or nothing — is a format fault however it is worded. The model sees only the TEXT
 * of its earlier replies, so after a few turns it copied that shape: "Here are the minutes for …" with no
 * envelope and no minutes card, so no meeting was ever filed (and no "card below" wording to catch). Pure.
 */
export function strictJsonReplyIsProse(raw: string, parsed: { uiElement: unknown }): boolean {
    if (parsed.uiElement) return false;
    const t = raw.trim();
    if (!t) return true;   // an empty reply
    return !t.startsWith('{') && !/"(?:reply|uiElement)"\s*:/.test(t);
}

/** The retry sent when strictJsonReplyIsProse: model-only, never stored or shown. */
export const JSON_FORMAT_RETRY = '[Format check from the system, not the user] Your reply above was plain text (or empty), but every reply must be the one JSON object your instructions describe — {"reply": "<your words>", "uiElement": {<the card>} or null}. If the user\'s message held meeting notes or a transcript, uiElement is the minutes card. If they asked to change, approve or reject a meeting, it is the meeting_action_proposal card. Send your answer again as that JSON object and nothing else.';

/**
 * How long the "send that again as JSON" retry may take, or 0 to skip it. The request has 26 s in all.
 */
export const CARD_RETRY_DEADLINE_MS = 23_500;   // of the 26 s: leaves time to save the reply and answer
export const CARD_RETRY_MAX_MS = 12_000;
export const CARD_RETRY_MIN_MS = 4_000;
export function cardRetryTimeoutMs(t: { requestElapsedMs: number; replyElapsedMs: number }): number {
    // Issues #53/#54: this used to run only when the first reply took under 10 s, so the Business Mentor's
    // 12–16 s replies never got their card back. Now it uses whatever is left of the request, if that's enough.
    const left = CARD_RETRY_DEADLINE_MS - t.requestElapsedMs;
    return left >= CARD_RETRY_MIN_MS ? Math.min(CARD_RETRY_MAX_MS, left) : 0;
}

/** The one follow-up turn sent when proseReplyLostItsCard: model-only, never stored or shown. */
// Also sent for a JSON reply whose uiElement was null (#124), so it doesn't say the reply was plain text.
export const CARD_FORMAT_RETRY = '[Format check from the system, not the user] Your reply above points at something below it (a card, a button, a draft or a lead), but no card came with it: they would see "below" and nothing there. Plain text or "uiElement": null never draws one, and a "[Card: …]" line in text is not a card. Send that reply again as the JSON object your instructions describe — {"reply": "<your words>", "uiElement": {<the card>}} — and nothing else. If no card fits after all, send {"reply": "<your words, without mentioning a card>", "uiElement": null}.';

/**
 * What to keep when a reply points at a card that was not drawn (Fix pipeline #33, prod 2026-11-10).
 * Three Blog Writer replies said "the card below…" over nothing, and the card the model sent (if any)
 * was only console.warn'd, gone by the time anyone looked. This is stored as a hidden role 'system'
 * chat message beside the reply, like the [suppressed:…] row, so the cause can be read afterwards:
 * no card sent, a card the server refused (sentType set), or a reply that was prose, not JSON.
 * Capped so one bad turn can't write a huge row. Pure.
 */
export const DROPPED_CARD_TAG = '[card-dropped]';
export function droppedCardRecord(input: { route: string; roleKey: string | null; sentUiElement: unknown; raw: string }): { content: string; uiElementJson: Record<string, unknown> } {
    const sent = input.sentUiElement && typeof input.sentUiElement === 'object' ? input.sentUiElement as Record<string, unknown> : null;
    const sentType = typeof sent?.type === 'string' ? sent.type : null;
    let sentJson: string | null = null;
    if (sent) { try { sentJson = JSON.stringify(sent).slice(0, 4000); } catch { sentJson = null; } }
    const replyWasJson = input.raw.trimStart().startsWith('{');
    const why = sentType ? `sent ${sentType}, not drawn` : replyWasJson ? 'no card in the reply' : 'reply was prose, not JSON';
    return {
        content: `${DROPPED_CARD_TAG} ${input.route} / ${input.roleKey ?? '?'}: ${why}`,
        uiElementJson: { route: input.route, roleKey: input.roleKey, sentType, sentCard: sentJson, replyWasJson, rawLength: input.raw.length, rawEnd: input.raw.slice(-1500) },
    };
}

/**
 * Pictures (staging 2026-11-05): asked for a picture, the Website Assistant replied "I'm generating a
 * dramatic film scene for that section now. Once it's created, I'll add it to your site" — with no
 * card, and nothing ever came. A reply cannot make, find or place a picture; only a site_picture card
 * does, on a click. So a reply that says it is doing so is replaced.
 */
const PICTURE_CLAIM = new RegExp([
    /\bI(?:'|’)?m (?:now )?(?:generating|creating|making|finding|searching|looking for|adding|placing|putting)\b/.source,
    /\bI(?:'|’)?ll (?:generate|create|make|find|add|place|put|drop|insert)\b[^.\n]{0,60}\b(?:picture|image|photo|video|clip|it)\b/.source,
    /\bI will (?:generate|create|make|find|add|place|put|insert)\b[^.\n]{0,60}\b(?:picture|image|photo|video|clip|it)\b/.source,
    /\b(?:I(?:'|’)?ve|I have) (?:generated|created|made|found|added|placed|put|inserted)\b[^.\n]{0,60}\b(?:picture|image|photo|video|clip)\b/.source,
    /\bonce (?:it(?:'|’)?s|it is) (?:created|generated|ready|made|done)\b/.source,
    /\b(?:generating|creating) (?:it|that|the (?:picture|image)|one) now\b/.source,
].join('|'), 'i');

/** Only a reply about a picture: "I'll add it to your home page" beside a page-change card is fine. */
const ABOUT_PICTURE = /\b(?:picture|image|photo|illustration|graphic|visual|scene|video|clip|footage)s?\b/i;
export function replyClaimsPicture(content: string): boolean {
    return ABOUT_PICTURE.test(content) && PICTURE_CLAIM.test(content);
}

/** The Website Assistant's reply: never "I'm creating it" — with the card, point at it; without, say plainly. */
export function pictureReply(content: string, hasPictureCard: boolean): string {
    if (!replyClaimsPicture(content)) return content;
    return hasPictureCard
        ? 'Here it is — choose “Choose from My Content”, “Create with AI” or “Find stock photos” below, then pick the one you like. Nothing is made or added until you do.'
        : 'I can’t make or add a picture from a message — ask me for a picture for a section and I’ll put the options here for you to choose from. Nothing has been made or added.';
}

/**
 * The Website Assistant's reply with NO card (prod 2026-11-07, Restorative Futures, org 41): asked to
 * "fill in the content on the blank pages", it answered "I've filled in all five blank pages…" and
 * described each — with no card at all. Nothing changed; the pages stayed blank, and the next morning
 * it had to admit it. Only a card's click changes the site, so a reply that says it already changed
 * the site, beside no card, is replaced. Narrow on purpose: "Your home page has a hero" (describing
 * the draft) and "I can add that" (an offer) are kept.
 */
const SITE_CHANGE_CLAIM = new RegExp([
    /\b(?:I(?:'|’)?ve|I have)\s+(?:now\s+|just\s+|also\s+)?(?:filled(?: in)?|added|updated|changed|written|rewritten|wrote|removed|deleted|moved|replaced|created|built|made|put|placed|switched|turned|renamed|reworded|fixed|copied|imported|applied|set up)\b(?![^.\n]{0,40}\b(?:card|below|above|button)\b)/.source,
    /\b(?:is|are) now (?:on|in) your (?:site|website|draft|page|home page)\b/.source,
    /\b(?:all|it(?:'|’)?s|that(?:'|’)?s) done\b/.source,
].join('|'), 'i');

export const SITE_NO_CARD_REPLY = 'I haven’t changed your website — the change didn’t come through with this reply, so nothing was applied. Ask me again and I’ll set the change out here for you to approve.';

export function replyClaimsSiteChange(content: string): boolean {
    return SITE_CHANGE_CLAIM.test(content);
}

/** The Website Assistant's reply when no card came with it: never "I've filled in the pages". */
export function siteNoCardReply(content: string, hasCard: boolean): string {
    if (hasCard || !replyClaimsSiteChange(content)) return content;
    return SITE_NO_CARD_REPLY;
}

/**
 * The one card in a reply, however the model shaped it. Every route draws ONE card, and every card
 * check downstream reads a single object — so a LIST of cards, or cards under "uiElements" / "cards",
 * matched no card type and was dropped without a word. Prod 2026-11-07 (org 40, Business Mentor):
 * asked to make three changes, it sent them together, turn after turn; the user saw "the card is
 * below" and no card six times, and even the ticket she asked for about it vanished the same way.
 * The token counts showed the cards were written. Now the first card is kept and the rest are said.
 */
export const MORE_CARDS_NOTE = '(I can show one change at a time. Ask me for the next one when you’ve dealt with this.)';
export function firstCard(parsed: Record<string, unknown>): { card: unknown | null; extra: number } {
    const isCard = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    for (const key of ['uiElement', 'uiElements', 'cards', 'ui_element']) {
        const v = parsed[key];
        if (isCard(v)) return { card: v, extra: 0 };
        if (Array.isArray(v)) {
            const cards = v.filter(isCard);
            if (cards.length) return { card: cards[0], extra: cards.length - 1 };
        }
    }
    // The card under some other key ("card", "proposal", the card's own type name…) — but only an object that
    // IS a card (a string `type`), and only when exactly one is there (Minute Taker run B, staging 2026-11-17:
    // "I've prepared a card" over a reply whose card never reached the page).
    // An explicit `"uiElement": null` is the model saying "no card" — keep it (#703 review).
    if ('uiElement' in parsed && parsed.uiElement === null) return { card: null, extra: 0 };
    const typed = Object.entries(parsed)
        .filter(([k, v]) => k !== 'reply' && isCard(v) && typeof (v as { type?: unknown }).type === 'string')
        .map(([, v]) => v);
    if (typed.length === 1) return { card: typed[0], extra: 0 };
    return { card: null, extra: 0 };
}

/**
 * Fix pipeline #119 (prod 2026-12-01, org 41): "an assistant tells me it's done something, but when I check, nothing
 * has changed". In that workspace's chats the Website Assistant wrote "I've set up the new headline for your home
 * page: it now says who the training is for" and "I've set this up for you" beside a change the user still had to
 * approve. confirmCardReply only guards a fixed list of card types; every other card that waits for a click
 * (site_changes, site_words, every *_proposal and *_edit card) let a done-claim through.
 *
 * True for a card whose change only happens on the user's click and that hasn't been answered or refused.
 */
const PENDING_CARD_TYPES = new Set(['site_changes', 'site_words']);
export function isPendingActionCard(ui: unknown): boolean {
    if (!ui || typeof ui !== 'object' || Array.isArray(ui)) return false;
    const u = ui as { type?: unknown; settled?: unknown; outcome?: unknown; blocked?: unknown };
    // The saved click is an object ({ status, note, at }: mentor-card-outcome.ts). A string `outcome` is the card's own
    // field (lead_action_proposal set_outcome: "won" | "lost" | "disqualified"), not an answer (review round 5 on #995).
    const answered = !!u.outcome && typeof u.outcome === 'object';
    if (u.settled || answered || (typeof u.blocked === 'string' && u.blocked)) return false;
    if (typeof u.type !== 'string') return false;
    return PENDING_CARD_TYPES.has(u.type) || /_(?:proposal|edit)$/.test(u.type);
}

/**
 * A sentence that says the change is already made. Narrow on purpose (no "put" or "made": "I've put together a new
 * headline" introduces the proposal, review on #995): "I've drafted …", "I've written the search
 * below" and "I've set this one up below — press Write it" describe what is waiting for the click, and stay.
 */
const DONE_CLAIM = new RegExp([
    /\b(?:I(?:'|’)ve|I have)\s+(?:now\s+|just\s+|also\s+|already\s+)?(?:updated|changed|saved|switched|added|removed|deleted|set(?:\s+up)?|rewritten|rewrote|replaced|renamed|moved|applied|turned|published|scheduled|rescheduled|booked|approved|declined|marked|fixed|filled(?:\s+in)?|placed|swapped|centred|centered|reworded|sorted|done)\b/.source,
    /\b(?:it|this|that|(?:the|their|its|your)\s+(?:[\w’'-]+\s+){0,3}?(?:page|post|section|headline|heading|banner|email|wording|text|setting|settings|schedule|search|article|picture|photo|image|goal|rule|number|website|address|details|name|notes|rating))\s+(?:now\s+(?:says|reads|shows|has|is|includes|uses|goes|sits)\b|(?:is|are|has been|have been)\s+(?:now\s+)?(?:updated|changed|saved|live|done|applied|published|set up|in place)\b)/.source,
    // A lead's detail said to hold its new value already: "The phone number is now 0800…" beside a pending
    // edit_details card. Scoped to those nouns on purpose — "This is now much shorter" or "The headline is now
    // clearer" describe a proposal on other assistants' cards (review on #1004).
    /\b(?:the|their|its|your)\s+(?:[\w’'-]+\s+){0,2}?(?:number|website|address|details|name|notes|rating)\s+(?:is|are)\s+now\s+(?!shown\b|ready\b|waiting\b|on the card\b|below\b|for you\b)\S/.source,
    /\b(?:all|it(?:'|’)s|that(?:'|’)s)\s+(?:done|sorted|all set)\b/.source,
    // A bare "Done." / "All set!" (review round 2 on #995: it stayed, followed by "Nothing has changed yet").
    /^\s*(?:done|all done|all set|sorted)\s*[.!]*\s*$/.source,
].join('|'), 'i');
/** The sentence itself points at the click or is a condition: not a claim. */
// approv\w* / confirm\w*: "Thanks for approving the banner earlier: I've updated it" is about a click that happened (review on #995).
// "card"/"button" only when they point at the click ("the button below", "press the button"): "I've changed the button
// colour to green" is a website edit and still counts as a claim (review round 6 on #995).
const ABOUT_THE_CLICK = /\b(?:below|above|(?:card|button|box)\s+(?:below|above)|press\w*|click\w*|tap\w*|approv\w*|confirm\w*|once you|when you|after you|if you|until you)\b/i;
const NEGATED_SENTENCE = /\b(?:haven(?:'|’)?t|hasn(?:'|’)?t|have not|has not|didn(?:'|’)?t|did not|won(?:'|’)?t|will not|can(?:'|’)?t|cannot|isn(?:'|’)?t|nothing|not yet)\b/i;

function claimsDone(sentence: string): boolean {
    const s = sentence.trim();
    if (!s || s.endsWith('?')) return false;
    if (NEGATED_SENTENCE.test(s) || ABOUT_THE_CLICK.test(s)) return false;
    return DONE_CLAIM.test(s);
}

// Not after "e.g." / "i.e." / "etc." and the like (review round 2 on #995: "(e.g. "Training …"). Let me know." was cut
// in two and the customer saw the fragment).
export const SENTENCE_BREAK = /(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|approx|vs|Mr|Mrs|Ms|Dr|St|No)\.)\s+/i;
const QUOTED_LINE = /^\s*>/;

/** True when a line of the reply (outside a quoted "> " line of proposed wording) says the change is made. */
export function replyClaimsDone(content: string): boolean {
    return content.split('\n').some((line) => !QUOTED_LINE.test(line) && line.split(SENTENCE_BREAK).some(claimsDone));
}

const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/;
const QUOTATION = /["“”]/;
const PRESENT: Record<string, string> = {
    updated: 'updates', changed: 'changes', saved: 'saves', switched: 'switches', added: 'adds', removed: 'removes', deleted: 'deletes',
    'set up': 'sets up', set: 'sets', rewritten: 'rewrites', rewrote: 'rewrites', replaced: 'replaces', renamed: 'renames', moved: 'moves',
    applied: 'applies', turned: 'turns', published: 'publishes', scheduled: 'schedules', rescheduled: 'reschedules', booked: 'books',
    marked: 'marks', fixed: 'fixes', 'filled in': 'fills in', filled: 'fills', placed: 'places', swapped: 'swaps', centred: 'centres', centered: 'centers',
    reworded: 'rewords',
};
const FUTURE: Record<string, string> = { says: 'say', reads: 'read', shows: 'show', has: 'have', is: 'be', includes: 'include', uses: 'use', goes: 'go', sits: 'sit' };
const BARE_OBJECT = /^\s*(?:this|it|that|them|these|those|everything)(?:\s+(?:one|up|in|out))?(?:\s+for you)?\s*(?:now|already)?\s*[.!]*\s*$/i;
const FIRST_PERSON_DONE_ALL = /\b(?:I(?:'|’)ve|I have)\s+(?:now\s+|just\s+|also\s+|already\s+)?(set\s+up|filled\s+in|[a-z]+)\b/gi;

/**
 * A claim sentence said as what the change WILL do: "I've added a testimonial section" → "Adds a testimonial section"
 * (a list item) or "This change adds …"; "The new headline now reads: "…"" → "The new headline will read: "…"". Null
 * when there is no plain way to say it, and the sentence is dropped instead.
 */
function asProposal(sentence: string, o: { bullet: boolean }): string | null {
    let out = sentence.replace(/\bnow\s+(says|reads|shows|has|is|includes|uses|goes|sits)\b/gi, (_m, v: string) => `will ${FUTURE[v.toLowerCase()]}`)
        .replace(/\b(?:is|are|has been|have been)\s+(?:now\s+)?(updated|changed|saved|live|applied|published|set up|in place)\b/gi, (_m, st: string) => `will be ${st}`);
    // Every "I've <verb>" in turn, not just the first (review round 4 on #995: "I've drafted a new headline and I've
    // updated the intro" lost the whole sentence because "drafted" came first). One that can't be reworded is left.
    out = out.replace(FIRST_PERSON_DONE_ALL, (whole: string, word: string, at: number, all: string) => {
        const verb = PRESENT[word.toLowerCase().replace(/\s+/g, ' ')];
        if (!verb) return whole;
        // Nothing but a pronoun after it ("I've set this up for you."): "This change sets this up" says nothing.
        if (BARE_OBJECT.test(all.slice(at + whole.length))) return whole;
        const atStart = !all.slice(0, at).trim();
        return atStart ? (o.bullet ? verb.charAt(0).toUpperCase() + verb.slice(1) : `This change ${verb}`) : `this change ${verb}`;
    });
    return out === sentence ? null : out;
}

/** Says the click is what makes the change: no line is added when the reply already does. */
const SAYS_CLICK_NEEDED = /\b(?:press|click|tap|approve|confirm|below|button\s+(?:below|above)|nothing (?:changes|is saved|goes live|is sent|runs|happens))\b/i;
export const PENDING_CHANGE_NOTE = 'Nothing has changed yet: it only happens when you press the button below.';

/**
 * The reply beside a card that still waits for its click (#119): the sentences that say the change is made are taken
 * out, and when nothing left says the click is needed, a line saying so is added. The rest (the proposed wording, what
 * it will do) stays as the model wrote it. A reply that was only the claim becomes CONFIRM_BELOW_REPLY.
 */
export function pendingCardReply(content: string, card: unknown): string {
    if (!isPendingActionCard(card) || !replyClaimsDone(content)) return content;
    const kept = content.split('\n').map((line) => {
        if (QUOTED_LINE.test(line)) return line;
        const bullet = LIST_ITEM.exec(line)?.[0] ?? '';
        const parts = line.slice(bullet.length).split(SENTENCE_BREAK);
        let changed = false;
        const left = parts.flatMap((p, i) => {
            if (!claimsDone(p)) return [p];
            changed = true;
            // Every claim is said as what the change WILL do (review rounds 2 and 3 on #995), so proposed wording and
            // lists survive; only a claim with no plain rewording ("I've set this up for you.", "Done.") goes.
            const told = asProposal(p, { bullet: !!bullet });
            return told && !claimsDone(told) ? [told] : [];
        });
        if (!changed) return line;
        return left.length ? bullet + left.join(' ') : null;
    }).filter((l): l is string => l !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!kept) return CONFIRM_BELOW_REPLY;
    return SAYS_CLICK_NEEDED.test(kept) ? kept : `${kept}\n\n${PENDING_CHANGE_NOTE}`;
}
