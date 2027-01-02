// src/utils/mentor-card-outcome.ts
// What the user did with a card the Business Mentor drew, so its next turn knows. The model is sent the
// TEXT of its earlier replies, never the card under them, so on staging (2026-10-26) it saw an empty
// Products & Services list after the user clicked "Remove this" and "corrected" itself: "there was no
// product for me to remove". Now the card's click (applied / failed / Not now / dismissed) is saved on
// the chat message (mentor.ts card_outcome) and the chat route adds one line under that reply.

import { sql } from 'drizzle-orm';

export const CARD_OUTCOMES = ['applied', 'failed', 'not_now', 'dismissed'] as const;
export type CardOutcome = typeof CARD_OUTCOMES[number];

export interface CardOutcomeRecord { status: CardOutcome; note: string | null; at?: string }

const NOTE_MAX = 300;

/** Pure: the request body checked. */
export function cleanCardOutcome(body: Record<string, unknown>): { ok: true; messageId: number; status: CardOutcome; note: string | null } | { ok: false; error: string } {
    const messageId = Number(body.messageId);
    if (!Number.isInteger(messageId) || messageId <= 0) return { ok: false, error: 'Which message?' };
    if (!(CARD_OUTCOMES as readonly string[]).includes(String(body.outcome))) return { ok: false, error: 'What happened to the card?' };
    const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, NOTE_MAX) : null;
    return { ok: true, messageId, status: body.outcome as CardOutcome, note };
}

/**
 * Save the outcome on the card's message: this user's own chat in this workspace, an assistant reply
 * that carries a card. A later click (a retry after a failure) replaces it. False when no such message.
 */
export async function recordCardOutcome(db: any, orgId: number, userId: number, o: { messageId: number; status: CardOutcome; note: string | null }): Promise<boolean> {
    const outcome = JSON.stringify({ status: o.status, note: o.note });
    const res = await db.execute(sql`
        UPDATE chat_messages m
           SET ui_element_json = m.ui_element_json || jsonb_build_object('outcome', ${outcome}::jsonb || jsonb_build_object('at', now()))
          FROM chat_sessions s
         WHERE m.id = ${o.messageId}
           AND m.chat_session_id = s.id
           AND s.organisation_id = ${orgId}
           AND s.user_id = ${userId}
           AND m.role = 'assistant'
           AND jsonb_typeof(m.ui_element_json) = 'object'
     RETURNING m.id`);
    const rows = Array.isArray(res) ? res : res?.rows ?? [];
    return rows.length > 0;
}

/**
 * Pure: the line every OTHER structured route's model reads under an earlier reply that carried a card; null when it
 * carried none. Fix pipeline #61 / #78: those models only saw the PROSE of their own earlier replies, so their history
 * looked like plain-text answers and they kept answering in plain text — "the card below…" with no card. This names the
 * card that went with each reply. It claims nothing about what the user did with it (only the Mentor records that, in
 * cardOutcomeLine below), and says, like that line, that it is the system's.
 */
export function cardSentLine(uiElement: unknown): string | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as { type?: unknown; summary?: unknown; title?: unknown };
    if (typeof ui.type !== 'string' || !ui.type) return null;
    const label = [ui.summary, ui.title].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    const what = label ? `a ${ui.type} card — "${label.trim().replace(/\s+/g, ' ').slice(0, 160)}"` : `a ${ui.type} card`;
    return `[Sent with this reply: ${what}. It reached the user because it was in "uiElement". (Added by the system, never by you: never write a "[Card: …]" or "[Sent with this reply: …]" line yourself.)]`;
}

/**
 * Pure: the line under an earlier reply with a card on a structured route other than the Mentor's. A card the user
 * has answered (a saved outcome) says what they did — the report card's "Send report" or "Don't send" (FR#71: the
 * Video Producer could not tell, so it might call a declined report sent); one not answered yet keeps cardSentLine.
 */
export function historyCardLine(uiElement: unknown): string | null {
    const ui = uiElement as { outcome?: { status?: unknown } } | null;
    if (ui && typeof ui === 'object' && ui.outcome && (CARD_OUTCOMES as readonly unknown[]).includes(ui.outcome.status)) return cardOutcomeLine(uiElement);
    return cardSentLine(uiElement);
}

/** Pure: the line the model reads under an earlier reply that carried a card; null when it carried none.
 *  Fix pipeline #58: the model copied this bracketed shape into its own replies as "[Card: …]" text instead of
 *  a card, so the line now says it is the system's. */
export function cardOutcomeLine(uiElement: unknown): string | null {
    if (!uiElement || typeof uiElement !== 'object') return null;
    const ui = uiElement as { type?: unknown; summary?: unknown; outcome?: CardOutcomeRecord; answered?: unknown };
    if (typeof ui.type !== 'string') return null;
    const what = typeof ui.summary === 'string' && ui.summary.trim() ? `"${ui.summary.trim().slice(0, 200)}"` : `a ${ui.type} card`;
    const note = ui.outcome?.note ? ` (${ui.outcome.note})` : '';
    const status = ui.outcome?.status ?? (ui.answered === 'accepted' ? 'applied' : ui.answered === 'dismissed' ? 'dismissed' : null);
    const said = status === 'applied' ? `the user clicked it and it was saved${note}. That change has been made. It came after this reply, so anything you said before it described things as they were then: that was not a mistake, so don't correct it or apologise for it.`
        : status === 'failed' ? `the user clicked it but it failed${note}, so nothing changed.`
            : status === 'not_now' ? (note ? `the user declined it${note}, so nothing changed.` : 'the user chose "Not now", so nothing changed.')
                : status === 'dismissed' ? 'the user dismissed it, so nothing changed.'
                    : 'the user has not answered it yet, so nothing has changed.';
    return `[Card under this reply: ${what} — ${said} Trust this over your own guess about what happened. (Added by the system, never by you: a card only ever reaches the user as uiElement — never write a "[Card: …]" line yourself.)]`;
}
