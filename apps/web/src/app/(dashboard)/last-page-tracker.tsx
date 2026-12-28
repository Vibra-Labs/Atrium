"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { isSettingsPath, saveLastPage } from "@/lib/last-dashboard-page";
import { useSession } from "@/lib/session-context";

/** Remembers each dashboard page outside settings, so "Back to app" can return to it. */
export function LastPageTracker(): null {
  const pathname: string = usePathname();
  const query: string = useSearchParams().toString();
  const { orgId } = useSession();

  useEffect(() => {
    if (!isSettingsPath(pathname)) saveLastPage(orgId, query ? `${pathname}?${query}` : pathname);
  }, [pathname, query, orgId]);

  return null;
}
