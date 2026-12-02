// src/config/lead-send-schedule.ts
// When queued first emails go out (Leads board Phase 1b, docs/lead-board-plan.md §4 decision 6).
// Pure: the worker (netlify/functions/process-lead-sends.ts) and the board's estimate both use it.
//
// Queued emails send on WORKING DAYS (Mon–Fri) between 09:00 and 17:00 in the workspace's own time
// zone (booking_settings.timezone, Europe/London when unset), spread through the window rather than
// all at 9am: each worker tick sends the day's remaining budget divided by the ticks left.

import { MAX_FIRST_EMAILS_PER_ORG_PER_DAY } from './outreach-sequences';
import { utcToZoned, zonedToUtc, addDays, dayOf } from '../utils/booking-time';

export const SEND_WINDOW_FROM = '09:00';
export const SEND_WINDOW_UNTIL = '17:00';
/** How often the worker runs (netlify.toml schedule for process-lead-sends). */
export const SEND_TICK_MINUTES = 10;
/** Most emails one workspace sends in one tick, however far behind it is. */
export const MAX_SENDS_PER_TICK = 5;

const WORKING = new Set(['mon', 'tue', 'wed', 'thu', 'fri']);

/** The workspace's local day and whether the send window is open now (with minutes left in it). */
export function sendWindow(now: Date, timeZone: string): { date: string; open: boolean; minutesLeft: number; dayStart: Date } {
    const z = utcToZoned(now, timeZone);
    const dayStart = zonedToUtc(z.date, '00:00', timeZone);
    const from = zonedToUtc(z.date, SEND_WINDOW_FROM, timeZone).getTime();
    const until = zonedToUtc(z.date, SEND_WINDOW_UNTIL, timeZone).getTime();
    const t = now.getTime();
    const open = WORKING.has(z.day) && t >= from && t < until;
    return { date: z.date, open, minutesLeft: open ? Math.ceil((until - t) / 60000) : 0, dayStart };
}

/** The next moment the window opens after `now` (09:00 on the next working day, or today if before 9). */
export function nextWindowOpen(now: Date, timeZone: string): Date {
    const z = utcToZoned(now, timeZone);
    let date = z.date;
    for (let i = 0; i < 8; i++) {
        const opens = zonedToUtc(date, SEND_WINDOW_FROM, timeZone);
        if (WORKING.has(dayOf(date)) && opens.getTime() > now.getTime()) return opens;
        date = addDays(date, 1);
    }
    return zonedToUtc(addDays(z.date, 1), SEND_WINDOW_FROM, timeZone);
}

/** How many to send this tick: the day's remaining budget spread over the ticks left, 1..MAX_SENDS_PER_TICK. */
export function sendsThisTick(remainingToday: number, minutesLeft: number): number {
    if (remainingToday <= 0 || minutesLeft <= 0) return 0;
    const ticksLeft = Math.max(1, Math.ceil(minutesLeft / SEND_TICK_MINUTES));
    return Math.min(MAX_SENDS_PER_TICK, remainingToday, Math.max(1, Math.ceil(remainingToday / ticksLeft)));
}

/** "About N working days" for a batch of `count` first emails at the daily cap. */
export function workingDaysFor(count: number, perDay: number = MAX_FIRST_EMAILS_PER_ORG_PER_DAY): number {
    return count <= 0 ? 0 : Math.ceil(count / perDay);
}
