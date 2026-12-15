"use client";

import { useEffect, useState } from "react";
import { track } from "@/lib/track";

/** The address without its ?from= tag, so a reload doesn't count the click again. */
export function withoutFrom(href: string): string {
  const url: URL = new URL(href);
  url.searchParams.delete("from");
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Lifecycle emails link with ?from=<email>: record the click once, then drop the tag. */
export function useEmailClickTracking(): void {
  // Read on first render, before any page effect rewrites the address.
  const [from] = useState<string | null>(() =>
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("from") : null,
  );

  useEffect(() => {
    if (!from) return;
    track("email_clicked", { from });
    window.history.replaceState(window.history.state, "", withoutFrom(window.location.href));
  }, [from]);
}
