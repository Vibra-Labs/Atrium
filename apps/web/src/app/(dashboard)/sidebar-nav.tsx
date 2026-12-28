"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  FolderKanban,
  Settings,
  Calendar,
  BarChart3,
  Contact,
  ChevronDown,
  Ellipsis,
  type LucideIcon,
} from "lucide-react";
import { SIDEBAR_ITEMS, type SidebarItem } from "@atrium/shared";
import { useSideMenu } from "./side-menu";

const PAGES: Record<SidebarItem, { href: string; icon: LucideIcon }> = {
  overview: { href: "/dashboard", icon: LayoutDashboard },
  projects: { href: "/dashboard/projects", icon: FolderKanban },
  calendar: { href: "/dashboard/calendar", icon: Calendar },
  contacts: { href: "/dashboard/contacts", icon: Contact },
  reports: { href: "/dashboard/reports", icon: BarChart3 },
  settings: { href: "/dashboard/settings", icon: Settings },
};

type NavEntry = (typeof SIDEBAR_ITEMS)[number];

function isCurrent({ key }: NavEntry, pathname: string): boolean {
  const { href } = PAGES[key];
  return pathname === href || (href !== "/dashboard" && pathname.startsWith(href));
}

function itemClass(active: boolean): string {
  return `flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
    active ? "bg-[var(--muted)] font-medium" : "hover:bg-[var(--muted)] text-[var(--muted-foreground)]"
  }`;
}

function NavItem({ item, onNavigate }: { item: NavEntry; onNavigate?: () => void }): React.ReactElement {
  const active: boolean = isCurrent(item, usePathname());
  const { href, icon: Icon } = PAGES[item.key];
  return (
    <Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined} className={itemClass(active)}>
      <Icon size={18} />
      {item.label}
    </Link>
  );
}

/** The items the owner has hidden, so everyone can still get to them. */
function MoreItems({ items, onNavigate }: { items: NavEntry[]; onNavigate?: () => void }): React.ReactElement {
  const pathname: string = usePathname();
  // What the person chose on this page. Otherwise it's open only when the current page is inside.
  const [choice, setChoice] = useState<{ pathname: string; open: boolean } | null>(null);
  const open: boolean =
    choice?.pathname === pathname ? choice.open : items.some((item: NavEntry) => isCurrent(item, pathname));

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setChoice({ pathname, open: !open })}
        className={`w-full ${itemClass(false)}`}
      >
        <Ellipsis size={18} />
        More
        <ChevronDown size={14} className={`ml-auto transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div role="group" aria-label="More" className="space-y-1 pl-4">
          {items.map((item: NavEntry) => (
            <NavItem key={item.key} item={item} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </>
  );
}

export function SidebarNav({ onNavigate }: { onNavigate?: () => void } = {}): React.ReactElement {
  const { hidden } = useSideMenu();
  const hiddenItems: NavEntry[] = SIDEBAR_ITEMS.filter(({ key }) => hidden?.includes(key));
  const shown: NavEntry[] = SIDEBAR_ITEMS.filter(({ key }) => !hidden?.includes(key) && key !== "settings");
  const settings: NavEntry[] = SIDEBAR_ITEMS.filter(({ key }) => key === "settings");

  return (
    <nav aria-label="Main" className="space-y-1 flex-1">
      {shown.map((item: NavEntry) => (
        <NavItem key={item.key} item={item} onNavigate={onNavigate} />
      ))}
      {hiddenItems.length > 0 && <MoreItems items={hiddenItems} onNavigate={onNavigate} />}
      {settings.map((item: NavEntry) => (
        <NavItem key={item.key} item={item} onNavigate={onNavigate} />
      ))}
    </nav>
  );
}
