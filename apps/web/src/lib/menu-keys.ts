import { useEffect, useRef } from "react";

/** Closes a popover on an outside click, or on Escape with focus back on its button. */
export function useDismiss(
  open: boolean,
  close: () => void,
): { ref: React.RefObject<HTMLDivElement | null>; triggerRef: React.RefObject<HTMLButtonElement | null> } {
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent): void {
      if (!ref.current?.contains(event.target as Node)) close();
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      close();
      triggerRef.current?.focus();
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);
  return { ref, triggerRef };
}

/** Arrow keys, Home and End move focus among the items matching `selector`; true when handled. */
export function moveFocus(e: React.KeyboardEvent<HTMLElement>, selector: string): boolean {
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(selector));
  if (items.length === 0) return false;
  const i = items.indexOf(document.activeElement as HTMLElement);
  const next: Record<string, number> = {
    ArrowDown: (i + 1) % items.length,
    ArrowUp: (i - 1 + items.length) % items.length,
    Home: 0,
    End: items.length - 1,
  };
  if (!(e.key in next)) return false;
  e.preventDefault();
  items[next[e.key]].focus();
  return true;
}

/** Focuses the first item matching `selector` inside `root` once it has rendered. */
export function focusFirst(root: HTMLElement | null, selector: string): void {
  requestAnimationFrame(() => root?.querySelector<HTMLElement>(selector)?.focus());
}
