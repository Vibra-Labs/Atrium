"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { isSettingsPath } from "@/lib/last-dashboard-page";
import { SettingsSidebar } from "./dashboard/settings/settings-sidebar";

/** The desktop sidebar: the main menu (children), or the settings menu in its place while in settings. */
export function DashboardSidebar({ children }: { children: React.ReactNode }): React.ReactElement {
  const inSettings: boolean = isSettingsPath(usePathname());
  const ref = useRef<HTMLElement>(null);
  const wasInSettings = useRef<boolean>(inSettings);

  // The clicked link goes away with its menu, so start keyboard users at the top of the new one.
  useEffect(() => {
    if (wasInSettings.current === inSettings) return;
    wasInSettings.current = inSettings;
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
  }, [inSettings]);

  return (
    <aside
      ref={ref}
      tabIndex={-1}
      className="hidden md:flex w-64 border-r border-[var(--border)] p-4 flex-col sticky top-0 h-screen overflow-y-auto outline-none"
    >
      {inSettings ? <SettingsSidebar /> : children}
    </aside>
  );
}
