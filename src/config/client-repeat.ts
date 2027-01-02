// src/config/client-repeat.ts
// Repeating tasks on the Clients page: how often, and when the next one is due. Pure.
// src/utils/client-work.ts makes the next one when a task is finished.

export const REPEATS = ['weekday', 'week', 'fortnight', 'month', 'quarter', 'year'] as const;
export type Repeat = typeof REPEATS[number];
export const REPEAT_WORDS: Record<Repeat, string> = {
    weekday: 'Every weekday', week: 'Every week', fortnight: 'Every 2 weeks', month: 'Every month', quarter: 'Every 3 months', year: 'Every year',
};

const MONTHS: Partial<Record<Repeat, number>> = { month: 1, quarter: 3, year: 12 };
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The next due date: after the one just finished, and never already past, so a task left for three weeks
 * comes back once and not three times. `day` is the day of the month first chosen; a shorter month uses its last.
 */
export function nextDue(due: string, repeat: Repeat, today: string, day: number | null = null): string {
    const from = new Date(`${due}T00:00:00Z`);
    const months = MONTHS[repeat];
    if (months) {
        const want = day ?? from.getUTCDate();
        for (let n = months; ; n += months) {
            const last = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + n + 1, 0));
            const on = iso(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(want, last.getUTCDate()))));
            if (on >= today) return on;
        }
    }
    const step = repeat === 'week' ? 7 : repeat === 'fortnight' ? 14 : 1;
    const d = from;
    do { d.setUTCDate(d.getUTCDate() + step); } while (iso(d) < today || (repeat === 'weekday' && [0, 6].includes(d.getUTCDay())));
    return iso(d);
}
