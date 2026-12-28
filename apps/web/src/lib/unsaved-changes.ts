/** One thing on a page with unsaved edits. save() throws when it could not be saved. */
export interface UnsavedPart {
  /** As it reads mid-sentence, e.g. "company name". */
  label: string;
  save: () => Promise<void>;
  discard: () => void;
}

export interface FailedPart {
  label: string;
  message: string;
}

/** Saves each part on its own, so one failure doesn't stop the rest. Returns the ones that failed. */
export async function saveParts(parts: UnsavedPart[]): Promise<FailedPart[]> {
  const failed: FailedPart[] = [];
  for (const part of parts) {
    try {
      await part.save();
    } catch (err) {
      console.error(`Failed to save ${part.label}`, err);
      failed.push({ label: part.label, message: err instanceof Error ? err.message : "Something went wrong" });
    }
  }
  return failed;
}

export function joinLabels(labels: string[]): string {
  if (labels.length < 2) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** Whether following a link would open another page of this app. */
export function leavesPage(href: string, currentHref: string): boolean {
  const current: URL = new URL(currentHref);
  const next: URL = new URL(href, current);
  if (next.origin !== current.origin) return false;
  return next.pathname !== current.pathname || next.search !== current.search;
}

type LeaveGuard = () => Promise<boolean>;
let leaveGuard: LeaveGuard | null = null;

/** Set by the page while it has unsaved changes; null when it has none. */
export function setLeaveGuard(guard: LeaveGuard | null): void {
  leaveGuard = guard;
}

/** For buttons that navigate from code (sign out, switch workspace): asks first when there are unsaved changes. */
export async function mayLeave(): Promise<boolean> {
  return leaveGuard ? leaveGuard() : true;
}

type BackHandler = (e: PopStateEvent) => void;
let backHandler: BackHandler | null = null;

/** Set by the page while it has unsaved changes: sees the browser's Back and Forward before Next does. */
export function setBackHandler(handler: BackHandler | null): void {
  backHandler = handler;
}

/** Browsers call these listeners in the order they were added, so this runs from instrumentation-client.ts, before Next adds its own. */
export function watchBackButton(target: EventTarget): void {
  target.addEventListener("popstate", (e: Event) => backHandler?.(e as PopStateEvent));
}
