export const RECURRENCES = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type Recurrence = (typeof RECURRENCES)[number];

const MONTHS: Record<Exclude<Recurrence, "weekly">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

/**
 * The date one period after `from`. Month-based periods land on `day` (the schedule's
 * day of the month, default `from`'s), clamped to the last day of a shorter month:
 * Jan 31 → Feb 28 → Mar 31 when `day` is 31.
 */
export function nextIssueDate(from: Date, recurrence: Recurrence, day: number = from.getUTCDate()): Date {
  const next: Date = new Date(from.getTime());
  if (recurrence === "weekly") {
    next.setUTCDate(next.getUTCDate() + 7);
    return next;
  }
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + MONTHS[recurrence]);
  const lastDay: number = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
}

/**
 * A YYYY-MM-DD at 10:00 UTC. That is still the same day from UTC-10 (Hawaii) to UTC+13
 * (New Zealand summer time), so the invoice is issued on the day the workspace chose.
 */
export function issueDateOn(day: string): Date {
  return new Date(`${day.slice(0, 10)}T10:00:00.000Z`);
}

const DAY_MS: number = 24 * 60 * 60 * 1000;

function utcMidnight(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Whole days from the day an invoice was created (YYYY-MM-DD, in the workspace's
 * timezone) to the day it's due (a date picked in the form, stored at midnight UTC).
 */
export function paymentTermDays(createdOn: string, dueDate: Date): number {
  return Math.round((utcMidnight(dueDate) - Date.parse(`${createdOn}T00:00:00.000Z`)) / DAY_MS);
}

/** `next` if it's still ahead of `now`; otherwise the schedule's first period after `now`. */
export function firstPeriodAfter(next: Date, recurrence: Recurrence, day: number, now: Date): Date {
  let at: Date = next;
  while (at.getTime() <= now.getTime()) at = nextIssueDate(at, recurrence, day);
  return at;
}

/** The due date `days` after `issuedFor`, at midnight UTC like a due date picked in the form. */
export function dueDateAfter(issuedFor: Date, days: number): Date {
  return new Date(utcMidnight(issuedFor) + days * DAY_MS);
}
