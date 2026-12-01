export const RECURRENCES = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type Recurrence = (typeof RECURRENCES)[number];

const MONTHS: Record<Exclude<Recurrence, "weekly">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

/**
 * The date one period after `from`. Month-based periods keep the day of the month,
 * clamped to the last day of a shorter month (Jan 31 + 1 month = Feb 28).
 */
export function nextIssueDate(from: Date, recurrence: Recurrence): Date {
  const next: Date = new Date(from.getTime());
  if (recurrence === "weekly") {
    next.setUTCDate(next.getUTCDate() + 7);
    return next;
  }
  const day: number = from.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + MONTHS[recurrence]);
  const lastDay: number = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next;
}
