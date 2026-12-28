"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  FolderKanban,
  Settings,
  Calendar,
  BarChart3,
  Contact,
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

export function SidebarNav({ onNavigate }: { onNavigate?: () => void } = {}): React.ReactElement {
  const pathname: string = usePathname();
  const { hidden } = useSideMenu();

  return (
    <nav aria-label="Main" className="space-y-1 flex-1">
      {SIDEBAR_ITEMS.filter(({ key }) => !hidden?.includes(key)).map(({ key, label }) => {
        const { href, icon: Icon } = PAGES[key];
        const isActive: boolean =
          pathname === href ||
          (href !== "/dashboard" && pathname.startsWith(href));
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
              isActive
                ? "bg-[var(--muted)] font-medium"
                : "hover:bg-[var(--muted)] text-[var(--muted-foreground)]"
            }`}
          >
            <Icon size={18} />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
