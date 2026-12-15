import type { GettingStarted, GettingStartedItem } from "@atrium/shared";

export const CHECKLIST_ITEMS: GettingStartedItem[] = ["project", "client", "shared", "branding"];

export function doneItems(progress: GettingStarted): GettingStartedItem[] {
  return CHECKLIST_ITEMS.filter((item) => progress[item]);
}

/**
 * Items done since this browser last looked, to report once each. With nothing seen before
 * (first visit) none are reported, so steps done before the checklist existed aren't counted.
 */
export function newlyCompleted(progress: GettingStarted, seen: GettingStartedItem[] | null): GettingStartedItem[] {
  if (seen === null) return [];
  return doneItems(progress).filter((item) => !seen.includes(item));
}

/** What this browser has already seen done, from localStorage; null on a first visit or bad data. */
export function parseSeen(raw: string | null): GettingStartedItem[] | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return null;
    return value.filter((v): v is GettingStartedItem => (CHECKLIST_ITEMS as string[]).includes(v));
  } catch (err) {
    console.error("Ignoring unreadable checklist state", err);
    return null;
  }
}

/** The card has something to show: a new workspace with steps left. Unknown data shows nothing. */
export function checklistOpen(progress: GettingStarted | null): boolean {
  return !!progress && progress.newWorkspace && doneItems(progress).length < CHECKLIST_ITEMS.length;
}

/**
 * Whether the checklist is on the dashboard: open and not hidden. Unknown data counts as not
 * showing, so other prompts aren't held back by a failed request.
 */
export function checklistShowing(progress: GettingStarted | null, hidden: string[] | null): boolean {
  return !!hidden && !hidden.includes("gettingStarted") && checklistOpen(progress);
}
