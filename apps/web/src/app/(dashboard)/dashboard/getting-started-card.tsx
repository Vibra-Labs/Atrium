"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, X } from "lucide-react";
import type { GettingStarted, GettingStartedItem } from "@atrium/shared";
import { apiFetch } from "@/lib/api";
import { track } from "@/lib/track";
import { useSession } from "@/lib/session-context";
import { CHECKLIST_ITEMS, checklistOpen, doneItems, newlyCompleted, parseSeen } from "./getting-started";

interface ItemLabel {
  title: string;
  hint: string;
  action: string;
  href?: string;
}

const LABELS: Record<GettingStartedItem, ItemLabel> = {
  project: { title: "Create a project", hint: "Your own, not the sample.", action: "New project" },
  client: {
    title: "Invite a client",
    hint: "Add them as a contact, then invite them to the portal.",
    action: "Go to contacts",
    href: "/dashboard/contacts",
  },
  shared: {
    title: "Share a file or update",
    hint: "Give your client something to see when they log in.",
    action: "Open projects",
    href: "/dashboard/projects",
  },
  branding: {
    title: "Add your branding",
    hint: "Your logo and colour on the client portal.",
    action: "Set branding",
    href: "/dashboard/settings/branding",
  },
};

const ACTION_CLASS: string = "inline-flex items-center gap-1 text-xs font-semibold text-[var(--primary)] hover:underline";

/** First steps for a new workspace. Each ticks off from real data; hidden once all are done or dismissed. */
export function GettingStartedCard({
  onNewProject,
  onDismiss,
  onOpenChange,
}: {
  onNewProject: () => void;
  onDismiss: () => void;
  /** Whether the card renders, so the page knows when the dashboard is otherwise empty. */
  onOpenChange: (open: boolean) => void;
}): React.ReactElement | null {
  const { orgId } = useSession();
  const [progress, setProgress] = useState<GettingStarted | null>(null);

  useEffect(() => {
    apiFetch<GettingStarted>("/getting-started")
      .then(setProgress)
      .catch((err: unknown) => console.error("Failed to load the getting-started checklist", err));
  }, []);

  const open: boolean = checklistOpen(progress);
  useEffect(() => onOpenChange(open), [open, onOpenChange]);

  // Report each step once, the first time this browser sees it done.
  useEffect(() => {
    if (!progress) return;
    const key: string = `atrium:checklist-seen:${orgId}`;
    try {
      for (const item of newlyCompleted(progress, parseSeen(localStorage.getItem(key)))) {
        track("checklist_item_completed", { item });
      }
      localStorage.setItem(key, JSON.stringify(doneItems(progress)));
    } catch (err) {
      console.error("Failed to record checklist progress", err);
    }
  }, [progress, orgId]);

  if (!progress || !open) return null;
  const done: number = doneItems(progress).length;

  return (
    <section
      data-testid="getting-started"
      className="p-4 sm:p-5 border border-[var(--border)] rounded-2xl bg-[var(--background)] space-y-4 shadow-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm sm:text-base font-semibold text-[var(--foreground)]">Getting started</h2>
          <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
            {done} of {CHECKLIST_ITEMS.length} done. Clients who can log in are what make Atrium pay off.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            track("checklist_dismissed", { done });
            onDismiss();
          }}
          aria-label="Dismiss getting started"
          className="p-1 rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors"
        >
          <X size={16} />
        </button>
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {CHECKLIST_ITEMS.map((item) => {
          const label: ItemLabel = LABELS[item];
          const isDone: boolean = progress[item];
          return (
            <li
              key={item}
              data-testid={`checklist-${item}`}
              data-done={isDone}
              className="flex items-start gap-3 p-3 rounded-xl border border-[var(--border)]"
            >
              <span
                className={`w-5 h-5 mt-0.5 rounded-full flex items-center justify-center shrink-0 border ${
                  isDone
                    ? "bg-emerald-500 border-emerald-500 text-white"
                    : "border-[var(--border)] text-transparent"
                }`}
                aria-hidden="true"
              >
                <Check size={12} strokeWidth={3} />
              </span>
              <div className="min-w-0">
                <p
                  className={`text-sm font-medium ${
                    isDone ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"
                  }`}
                >
                  {label.title}
                  <span className="sr-only">{isDone ? " (done)" : " (to do)"}</span>
                </p>
                {!isDone && (
                  <>
                    <p className="text-xs text-[var(--muted-foreground)] mt-0.5">{label.hint}</p>
                    <div className="mt-2">
                      {label.href ? (
                        <Link href={label.href} className={ACTION_CLASS}>
                          {label.action}
                          <ChevronRight size={13} />
                        </Link>
                      ) : (
                        <button type="button" onClick={onNewProject} className={ACTION_CLASS}>
                          {label.action}
                          <ChevronRight size={13} />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
