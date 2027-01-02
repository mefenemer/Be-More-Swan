// src/config/client-items.ts
// Which client a piece of work is for (src/utils/client-items.ts). Pure.

/** An activity item's id without its state: rec-12, rec-ok-12 and rec-no-12 are one meeting. */
export const itemKey = (id: string): string => id.replace(/-(?:ok|no|x|sent|fail|failed|on|live|planned|built)-(\d+)$/, '-$1');

/** The meeting behind a key, if it is one of the Note Taker's (or another records role's) records. */
export const recordOf = (key: string): number | null => { const m = /^rec-(\d{1,9})$/.exec(key); return m ? Number(m[1]) : null; };

/** A call the Note Taker is booked for (meeting_bots). Once its minutes are linked, the key becomes theirs (rec-…). */
export const botKey = (botId: number): string => `bot-${botId}`;

const words = (s: string): string => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/** The one client whose full name is in the text. None, or more than one, is null: it is never guessed. */
export function clientNamed(text: string, clients: ReadonlyArray<{ id: number; name: string }>): number | null {
    const t = words(text);
    const hits = clients.filter((c) => { const n = words(c.name); return n.trim().length > 2 && t.includes(n); });
    return hits.length === 1 ? hits[0].id : null;
}
