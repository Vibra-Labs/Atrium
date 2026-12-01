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

/** A chosen YYYY-MM-DD at noon UTC, so it falls on that day in every timezone. */
export function firstIssueDate(day: string): Date {
  return new Date(`${day.slice(0, 10)}T12:00:00.000Z`);
}
