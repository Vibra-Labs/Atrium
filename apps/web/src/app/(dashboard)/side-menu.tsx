"use client";

import { createContext, useContext, useMemo, useState } from "react";
import type { SidebarItem } from "@atrium/shared";

interface SideMenuValue {
  /** What the owner has hidden for everyone in this workspace; null when it couldn't be loaded. */
  hidden: SidebarItem[] | null;
  setHidden: (hidden: SidebarItem[]) => void;
}

const SideMenuContext = createContext<SideMenuValue>({ hidden: null, setHidden: () => undefined });

/** Starts from what the server rendered, so a hidden item never flashes in while loading. */
export function SideMenuProvider({ start, children }: { start: SidebarItem[] | null; children: React.ReactNode }): React.ReactElement {
  const startKey: string = JSON.stringify(start);
  const [seenKey, setSeenKey] = useState<string>(startKey);
  const [hidden, setHidden] = useState<SidebarItem[] | null>(start);
  // A refresh or a switch of workspace brings a new answer from the server.
  if (seenKey !== startKey) {
    setSeenKey(startKey);
    setHidden(start);
  }
  const value = useMemo<SideMenuValue>(() => ({ hidden, setHidden }), [hidden]);
  return <SideMenuContext.Provider value={value}>{children}</SideMenuContext.Provider>;
}

export function useSideMenu(): SideMenuValue {
  return useContext(SideMenuContext);
}
