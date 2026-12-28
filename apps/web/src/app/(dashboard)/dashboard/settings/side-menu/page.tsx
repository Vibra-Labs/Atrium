"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SIDEBAR_ITEMS, type SidebarItem } from "@atrium/shared";
import { OwnerOnly } from "@/components/owner-only";
import { SettingsSection } from "@/components/settings-ui";
import { apiFetch } from "@/lib/api";
import { useSideMenu } from "../../../side-menu";
import { PageHeading } from "../page-heading";
import { useUnsavedPart } from "../unsaved-changes";

function sameItems(a: SidebarItem[], b: SidebarItem[]): boolean {
  return a.length === b.length && a.every((key: SidebarItem) => b.includes(key));
}

/**
 * Settings → Side menu. The owner chooses for everyone in the workspace; the wording and OwnerOnly
 * here are the only places in the web app that say so (on the server it is SidebarMenuService).
 */
export default function SideMenuPage(): React.ReactElement {
  const router = useRouter();
  const { hidden: saved, setHidden: setSaved } = useSideMenu();
  const [draft, setDraft] = useState<SidebarItem[] | null>(null);
  const hidden: SidebarItem[] = draft ?? saved ?? [];

  const save = async (): Promise<void> => {
    const res = await apiFetch<{ hidden: SidebarItem[] }>("/sidebar-menu", {
      method: "PUT",
      body: JSON.stringify({ hidden }),
    });
    setSaved(res.hidden); // the menu follows at once
    setDraft(null);
    router.refresh();
  };

  useUnsavedPart({
    dirty: draft !== null && saved !== null && !sameItems(draft, saved),
    label: "side menu",
    save,
    discard: () => setDraft(null),
  });

  const toggle = (key: SidebarItem, show: boolean): void =>
    setDraft(show ? hidden.filter((k: SidebarItem) => k !== key) : [...hidden, key]);

  return (
    <div>
      <PageHeading title="Side menu" intro="Choose what everyone on your team sees in the main menu." />
      {saved === null ? (
        <p className="text-sm text-[var(--muted-foreground)]">Couldn&apos;t load the side menu. Reload the page to try again.</p>
      ) : (
        <OwnerOnly>
          <div>
            <SettingsSection>
              <div className="space-y-3">
                {SIDEBAR_ITEMS.map(({ key, label, alwaysShown }) => (
                  <label
                    key={key}
                    className={`flex w-fit items-center gap-3 text-sm ${alwaysShown ? "cursor-default" : "cursor-pointer"}`}
                  >
                    <input
                      type="checkbox"
                      checked={!hidden.includes(key)}
                      disabled={alwaysShown}
                      onChange={(e) => toggle(key, e.target.checked)}
                    />
                    <span>
                      {label}
                      {alwaysShown && <span className="text-[var(--muted-foreground)]"> (always shown)</span>}
                    </span>
                  </label>
                ))}
              </div>
              <p className="text-xs text-[var(--muted-foreground)]">
                This only tidies the menu. Hidden pages still open from links and search, and nobody&apos;s access changes.
              </p>
            </SettingsSection>
          </div>
        </OwnerOnly>
      )}
    </div>
  );
}
