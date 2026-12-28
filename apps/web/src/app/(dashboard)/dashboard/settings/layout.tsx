"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { SETTINGS_PATH } from "@/lib/last-dashboard-page";
import { LISTS_PATH } from "./settings-menu";
import { UnsavedChangesProvider } from "./unsaved-changes";

/** Pages with a side-by-side preview or plan cards need more than one column's width. */
const WIDE_PATHS: string[] = [`${SETTINGS_PATH}/branding`, `${SETTINGS_PATH}/billing`];

function BackLink({ href, label, className = "" }: { href: string; label: string; className?: string }): React.ReactElement {
  return (
    <Link
      href={href}
      className={`inline-flex items-center gap-1 -ml-1 mb-4 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] ${className}`}
    >
      <ChevronLeft size={16} />
      {label}
    </Link>
  );
}

/** The page column. The menu itself is in the main sidebar; on a phone it is the settings page. */
export default function SettingsLayout({ children }: { children: React.ReactNode }): React.ReactElement {
  const pathname: string = usePathname();

  return (
    <div className={`settings-page mx-auto w-full ${WIDE_PATHS.includes(pathname) ? "max-w-5xl" : "max-w-[640px]"}`}>
      {pathname.startsWith(`${LISTS_PATH}/`) ? (
        <BackLink href={LISTS_PATH} label="Projects and contacts" />
      ) : (
        pathname !== SETTINGS_PATH && <BackLink href={SETTINGS_PATH} label="Settings" className="md:hidden" />
      )}
      <UnsavedChangesProvider>{children}</UnsavedChangesProvider>
    </div>
  );
}
