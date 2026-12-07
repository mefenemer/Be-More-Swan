// src/utils/goal-deadline.ts
//
// What a goal whose deadline has gone by should SAY (2026-12-05). The run-rate engine
// (goal-progress.ts) only grades pace, so after the deadline a goal that hit its target kept reading
// "On track to hit your target by the deadline", and one that fell short kept a pace verdict
// ("At risk", "Off track") about a date already behind it. The Mystery Shopper's Website Score goal
// read "84 · 100% · On track" eight days after its 27 Nov deadline.
//
// This is a label, not a new stored status: goals.status still comes from the engine, so the
// optimizer, the alerts and the summary counts behave exactly as before. The screens show
// `deadlineOutcome` in place of the status when it is set.
//
// Pure (no I/O) so it is unit-tested.

export type DeadlineOutcome = 'reached' | 'missed';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 'reached' / 'missed' once the deadline day is over, otherwise null. Null too when there is no
 * reading yet: with nothing measured we can't say either way, and the screens already say so.
 *
 * The deadline is a whole day: a goal "by 27 Nov" is judged from 28 Nov.
 */
export function goalDeadlineOutcome(
    g: { targetDate: Date | string | null | undefined; targetValue: unknown; latestValue: unknown },
    direction: 'increase' | 'decrease' | string | null | undefined,
    now: Date = new Date(),
): DeadlineOutcome | null {
    if (!g.targetDate || g.latestValue == null || g.latestValue === '') return null;
    const due = g.targetDate instanceof Date ? g.targetDate.getTime() : Date.parse(String(g.targetDate));
    if (!Number.isFinite(due) || now.getTime() < due + DAY_MS) return null;
    const latest = Number(g.latestValue);
    const target = Number(g.targetValue);
    if (!Number.isFinite(latest) || !Number.isFinite(target)) return null;
    const reached = direction === 'decrease' ? latest <= target : latest >= target;
    return reached ? 'reached' : 'missed';
}
