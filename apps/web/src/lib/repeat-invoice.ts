export type Recurrence = "weekly" | "monthly" | "quarterly" | "yearly";

export const REPEAT_OPTIONS: { value: Recurrence | ""; label: string }[] = [
  { value: "", label: "Does not repeat" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
  { value: "quarterly", label: "Every 3 months" },
  { value: "yearly", label: "Every year" },
];

export const REPEAT_LABEL: Record<Recurrence, string> = {
  weekly: "Repeats weekly",
  monthly: "Repeats monthly",
  quarterly: "Repeats quarterly",
  yearly: "Repeats yearly",
};

/** The repeat part of the create-invoice form. An empty `nextIssueOn` means no day was picked. */
export interface RepeatDraft {
  recurrence: Recurrence | "";
  nextIssueOn: string;
  autoSend: boolean;
}

export const EMPTY_REPEAT: RepeatDraft = { recurrence: "", nextIssueOn: "", autoSend: false };

export interface RepeatRequestFields {
  recurrence?: Recurrence;
  nextIssueOn?: string;
  autoSend?: boolean;
}

/**
 * The repeat fields to send when creating an invoice. Without a picked day the server works
 * the next one out from the workspace's date, keeping today's day of the month, so a
 * schedule started on the 31st stays at month-end.
 */
export function repeatRequest(draft: RepeatDraft): RepeatRequestFields {
  if (!draft.recurrence) return {};
  return {
    recurrence: draft.recurrence,
    ...(draft.nextIssueOn ? { nextIssueOn: draft.nextIssueOn } : {}),
    autoSend: draft.autoSend,
  };
}

const REPEAT_MONTHS: Record<Exclude<Recurrence, "weekly">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

/** A local date as YYYY-MM-DD, the format a date input uses. */
function toDateInput(d: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Tomorrow: the earliest next invoice, since the one being created covers today. */
export function tomorrowDateInput(): string {
  const d: Date = new Date();
  d.setDate(d.getDate() + 1);
  return toDateInput(d);
}

/** One period from today: the day shown for the next invoice until another is picked. */
export function defaultNextInvoice(recurrence: Recurrence): string {
  const d: Date = new Date();
  if (recurrence === "weekly") {
    d.setDate(d.getDate() + 7);
  } else {
    const day: number = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + REPEAT_MONTHS[recurrence]);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  return toDateInput(d);
}
