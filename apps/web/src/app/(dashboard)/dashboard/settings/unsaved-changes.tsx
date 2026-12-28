"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-modal";
import { primaryButton, secondaryButton } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { joinLabels, leavesPage, saveParts, setBackHandler, setLeaveGuard } from "@/lib/unsaved-changes";
import type { FailedPart, UnsavedPart } from "@/lib/unsaved-changes";

interface UnsavedContextValue {
  add: (id: string, part: UnsavedPart) => () => void;
  save: () => Promise<void>;
}

const UnsavedContext = createContext<UnsavedContextValue | null>(null);

function useUnsavedContext(): UnsavedContextValue {
  const value: UnsavedContextValue | null = useContext(UnsavedContext);
  if (!value) throw new Error("Unsaved changes are only tracked inside settings");
  return value;
}

/** Puts a field in the page's unsaved-changes bar while it is dirty. */
export function useUnsavedPart({ dirty, label, save, discard }: UnsavedPart & { dirty: boolean }): void {
  const { add } = useUnsavedContext();
  const id: string = useId();
  const latest = useRef({ save, discard });
  latest.current = { save, discard };

  useEffect(() => {
    if (!dirty) return;
    return add(id, {
      label,
      save: () => latest.current.save(),
      discard: () => latest.current.discard(),
    });
  }, [add, id, dirty, label]);
}

/** Text fields saved from the bar: Enter saves too, as in any form. */
export function SaveOnEnter({ children }: { children: React.ReactNode }): React.ReactElement {
  const { save } = useUnsavedContext();
  return (
    <div
      className="space-y-4"
      onKeyDown={(e: React.KeyboardEvent) => {
        const isTextField: boolean = e.target instanceof HTMLInputElement && !["checkbox", "range"].includes(e.target.type);
        if (e.key !== "Enter" || !isTextField || e.nativeEvent.isComposing) return;
        e.preventDefault();
        void save();
      }}
    >
      {children}
    </div>
  );
}

/** Saves every changed field on a settings page together, and asks before leaving with unsaved ones. */
export function UnsavedChangesProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const router = useRouter();
  const confirm = useConfirm();
  const { success } = useToast();
  const [parts, setParts] = useState<ReadonlyMap<string, UnsavedPart>>(new Map());
  const [failed, setFailed] = useState<FailedPart[]>([]);
  const [saving, setSaving] = useState<boolean>(false);
  const savingRef = useRef<boolean>(false);
  const partsRef = useRef<ReadonlyMap<string, UnsavedPart>>(parts);
  partsRef.current = parts;

  const add = useCallback((id: string, part: UnsavedPart): (() => void) => {
    setParts((prev) => new Map(prev).set(id, part));
    return () =>
      setParts((prev) => {
        const next: Map<string, UnsavedPart> = new Map(prev);
        next.delete(id);
        return next;
      });
  }, []);

  const save = useCallback(async (): Promise<void> => {
    if (savingRef.current || partsRef.current.size === 0) return;
    savingRef.current = true;
    setSaving(true);
    const failures: FailedPart[] = await saveParts([...partsRef.current.values()]);
    setFailed(failures);
    savingRef.current = false;
    setSaving(false);
    if (failures.length === 0) success("Changes saved");
  }, [success]);

  const discard = (): void => {
    setFailed([]);
    parts.forEach((part: UnsavedPart) => part.discard());
  };

  const dirty: boolean = parts.size > 0;
  const summary: string = joinLabels([...parts.values()].map((part: UnsavedPart) => part.label));
  const summaryRef = useRef<string>(summary);
  summaryRef.current = summary;

  useEffect(() => {
    if (!dirty) {
      setFailed([]);
      return;
    }
    let leaving: boolean = false;
    const pageState: unknown = window.history.state;
    const pageUrl: string = window.location.href;

    const mayLeavePage = async (): Promise<boolean> => {
      leaving = await confirm({
        title: "Leave without saving?",
        message: `Your changes to ${summaryRef.current} will be lost.`,
        confirmLabel: "Leave",
        variant: "danger",
      });
      return leaving;
    };

    // Closing the tab, reloading, or going to another site.
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (!leaving) e.preventDefault();
    };
    // Any link in the app. Caught before Next's own handler, which would already navigate.
    const onClick = (e: MouseEvent): void => {
      const link: HTMLAnchorElement | null = e.target instanceof Element ? e.target.closest("a") : null;
      if (!link?.href || link.target === "_blank" || link.hasAttribute("download")) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!leavesPage(link.href, window.location.href)) return;
      e.preventDefault();
      e.stopPropagation();
      void mayLeavePage().then((ok: boolean) => ok && router.push(link.href));
    };
    // The browser's Back and Forward: it has already moved, so put this page back before asking.
    const onPopState = (e: PopStateEvent): void => {
      if (leaving || !leavesPage(window.location.href, pageUrl)) return;
      e.stopImmediatePropagation();
      window.history.pushState(pageState, "", pageUrl);
      void mayLeavePage().then((ok: boolean) => ok && window.history.back());
    };

    setLeaveGuard(mayLeavePage);
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    setBackHandler(onPopState);
    return () => {
      setLeaveGuard(null);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
      setBackHandler(null);
    };
  }, [dirty, confirm, router]);

  const value = useMemo<UnsavedContextValue>(() => ({ add, save }), [add, save]);

  return (
    <UnsavedContext.Provider value={value}>
      {children}
      {/* Sticky, not fixed: it stays in the page column and takes its own space at the end, so it never hides a field. */}
      {dirty && (
        <aside
          aria-label="Unsaved changes"
          className="sticky bottom-4 z-30 mt-8 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 shadow-lg"
        >
          {failed.length > 0 && (
            <ul role="alert" className="mb-3 space-y-1 text-sm text-red-600 dark:text-red-400">
              {failed.map((part: FailedPart) => (
                <li key={part.label}>
                  Couldn&apos;t save {part.label}: {part.message}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <p className="min-w-0 flex-1 basis-48 text-sm">Unsaved changes: {summary}</p>
            <div className="flex gap-2">
              <button type="button" onClick={discard} disabled={saving} className={secondaryButton}>
                Discard
              </button>
              <button type="button" onClick={() => void save()} disabled={saving} className={primaryButton}>
                {saving ? "Saving..." : "Save changes"}
              </button>
            </div>
          </div>
        </aside>
      )}
    </UnsavedContext.Provider>
  );
}
