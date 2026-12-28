"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SignOutButton } from "../../sign-out-button";
import { BackToApp } from "./back-to-app";
import { SettingsBadge } from "./settings-badge";
import { useSettingsMenu } from "./settings-menu";
import type { SettingsEntry, SettingsGroup } from "./settings-menu";

/** What the main sidebar holds while in settings. */
export function SettingsSidebar(): React.ReactElement {
  const pathname: string = usePathname();
  const groups: SettingsGroup[] = useSettingsMenu();

  return (
    <>
      <BackToApp className="flex items-center gap-3 px-3 py-2 mb-4 rounded-lg text-sm text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)]" />
      <nav aria-label="Settings" className="flex-1 space-y-6 pb-4">
        {groups.map((group: SettingsGroup) => (
          <div key={group.label} className="space-y-1">
            <p className="px-3 pb-1 text-xs font-medium text-[var(--muted-foreground)]">{group.label}</p>
            {group.entries.map(({ href, label, icon: Icon, badge }: SettingsEntry) => {
              const isActive: boolean = pathname === href || pathname.startsWith(`${href}/`);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={isActive ? "page" : undefined}
                  className={`flex items-center gap-3 px-3 py-2 rounded-lg text-sm transition-colors ${
                    isActive ? "bg-[var(--muted)] font-medium" : "hover:bg-[var(--muted)] text-[var(--muted-foreground)]"
                  }`}
                >
                  <Icon size={18} className="shrink-0" />
                  <span className="flex-1 min-w-0">{label}</span>
                  {badge && <SettingsBadge text={badge} />}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="mt-auto pt-4 border-t border-[var(--border)]">
        <SignOutButton />
      </div>
    </>
  );
}
