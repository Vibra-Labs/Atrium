"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { SETTINGS_PATH } from "@/lib/last-dashboard-page";
import { SignOutButton } from "../../sign-out-button";
import { BackToApp } from "./back-to-app";
import { SettingsBadge } from "./settings-badge";
import { useSettingsMenu } from "./settings-menu";
import type { SettingsEntry, SettingsGroup } from "./settings-menu";

/** On a phone, the settings menu itself. With the sidebar showing (md and up), it opens the first workspace page. */
export default function SettingsMenuPage(): React.ReactElement {
  const router = useRouter();
  const groups: SettingsGroup[] = useSettingsMenu();

  useEffect(() => {
    if (window.matchMedia("(min-width: 768px)").matches) router.replace(`${SETTINGS_PATH}/branding`);
  }, [router]);

  return (
    <div className="md:hidden space-y-6">
      <BackToApp className="flex items-center gap-1 -ml-1 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)]" />
      <h1 className="text-xl font-bold tracking-tight">Settings</h1>
      <nav aria-label="Settings" className="space-y-6">
        {groups.map((group: SettingsGroup) => (
          <div key={group.label}>
            <p className="pb-1 text-xs font-medium text-[var(--muted-foreground)]">{group.label}</p>
            <div className="divide-y divide-[var(--border)]">
              {group.entries.map(({ href, label, hint, icon: Icon, badge }: SettingsEntry) => (
                <Link key={href} href={href} className="flex items-center gap-3 py-3">
                  <Icon size={18} className="shrink-0 text-[var(--muted-foreground)]" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium">{label}</span>
                    <span className="block text-xs text-[var(--muted-foreground)]">{hint}</span>
                  </span>
                  {badge && <SettingsBadge text={badge} />}
                  <ChevronRight size={16} className="shrink-0 text-[var(--muted-foreground)]" />
                </Link>
              ))}
            </div>
          </div>
        ))}
      </nav>
      <div className="-mx-3 border-t border-[var(--border)] pt-4">
        <SignOutButton />
      </div>
    </div>
  );
}
