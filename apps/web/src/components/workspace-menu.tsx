"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ChevronsUpDown, LogOut, PanelLeft, Plus, Settings } from "lucide-react";
import { focusFirst, moveFocus, useDismiss } from "@/lib/menu-keys";
import { SETTINGS_PATH, SIDE_MENU_PATH } from "@/lib/last-dashboard-page";
import { signOut } from "@/lib/sign-out";
import { mayLeave } from "@/lib/unsaved-changes";
import { resetWorkspaceCaches } from "@/lib/workspace-caches";

export type SwitchableOrg = {
  id: string;
  name: string;
  slug?: string | null;
};

const API_URL: string = process.env.NEXT_PUBLIC_API_URL || "";
const ITEM = "[data-workspace-item]";
const itemClass =
  "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-[var(--muted)] focus:bg-[var(--muted)] disabled:opacity-60";
const iconClass = "shrink-0 text-[var(--muted-foreground)]";

function Divider(): React.ReactElement {
  return <div role="separator" className="my-1 border-t border-[var(--border)]" />;
}

/**
 * The workspace's name at the top of the main menu. It always opens a menu: settings, the
 * workspaces to switch between, and signing out.
 *
 * Switching sends the user back to /dashboard rather than keeping them where
 * they were: project and client ids are scoped to a workspace, so a route
 * like /dashboard/projects/<id> is meaningless in the one being switched to.
 */
export function WorkspaceMenu({
  orgs,
  activeOrgId,
  orgName,
  logoSrc,
  hideLogo,
  showSettings = false,
  canCustomize = false,
  canCreate = false,
}: {
  orgs: SwitchableOrg[];
  activeOrgId: string | null;
  orgName: string | null;
  logoSrc: string | null;
  hideLogo?: boolean;
  /** Off in the setup wizard, which every dashboard page leads back to until it is finished. */
  showSettings?: boolean;
  /** The owner may choose what the side menu shows. */
  canCustomize?: boolean;
  /** The server would accept a new workspace from this person. */
  canCreate?: boolean;
}): React.ReactElement {
  const router = useRouter();
  const [open, setOpen] = useState<boolean>(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [error, setError] = useState<string>("");
  const close = useCallback((): void => setOpen(false), []);
  const { ref, triggerRef } = useDismiss(open, close);

  async function switchTo(organizationId: string): Promise<void> {
    if (organizationId === activeOrgId) {
      close();
      triggerRef.current?.focus();
      return;
    }
    if (!(await mayLeave())) return;
    setSwitching(organizationId);
    setError("");
    try {
      const res: Response = await fetch(`${API_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ organizationId }),
      });
      if (!res.ok) throw new Error(`set-active failed (${res.status})`);
      close();
      resetWorkspaceCaches();
      router.replace("/dashboard");
      router.refresh();
    } catch (err) {
      console.error("Failed to switch workspace", err);
      setError("Could not switch. Try again.");
    } finally {
      setSwitching(null);
    }
  }

  return (
    <div ref={ref} className="relative min-w-0 flex-1">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (open) return close();
          setError("");
          setOpen(true);
          focusFirst(ref.current, ITEM);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex items-center gap-2.5 min-w-0 w-full rounded-lg px-1 py-1 -mx-1 hover:bg-[var(--muted)] transition-colors"
      >
        {!hideLogo && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={logoSrc || "/icon-64.png"} alt="" className="h-7 w-7 object-contain shrink-0" />
        )}
        <span className="font-bold text-lg leading-tight truncate">{orgName || "Atrium"}</span>
        <span className="sr-only">, workspace menu</span>
        <ChevronsUpDown size={14} className="shrink-0 text-[var(--muted-foreground)]" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Workspace"
          onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
            if (e.key === "Tab") return close();
            moveFocus(e, ITEM);
          }}
          className="absolute left-0 top-full mt-1 z-50 w-56 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1 shadow-lg"
        >
          {showSettings && (
            <>
              <Link href={SETTINGS_PATH} role="menuitem" data-workspace-item onClick={close} className={itemClass}>
                <Settings size={16} className={iconClass} />
                Settings
              </Link>
              {canCustomize && (
                <Link href={SIDE_MENU_PATH} role="menuitem" data-workspace-item onClick={close} className={itemClass}>
                  <PanelLeft size={16} className={iconClass} />
                  Customize menu
                </Link>
              )}
              <Divider />
            </>
          )}

          <div role="group" aria-label="Workspaces" className="max-h-60 overflow-y-auto">
            {orgs.map((org: SwitchableOrg) => (
              <button
                key={org.id}
                type="button"
                role="menuitemradio"
                aria-checked={org.id === activeOrgId}
                data-workspace-item
                disabled={switching !== null}
                onClick={() => void switchTo(org.id)}
                className={itemClass}
              >
                <Check size={16} className={`shrink-0 ${org.id === activeOrgId ? "" : "invisible"}`} />
                <span className="truncate">{org.name}</span>
                {switching === org.id && <span className="ml-auto text-xs text-[var(--muted-foreground)]">…</span>}
              </button>
            ))}
          </div>
          {canCreate && (
            <Link href={`${SETTINGS_PATH}/organizations`} role="menuitem" data-workspace-item onClick={close} className={itemClass}>
              <Plus size={16} className={iconClass} />
              New workspace
            </Link>
          )}
          <Divider />

          <button type="button" role="menuitem" data-workspace-item onClick={() => void signOut()} className={itemClass}>
            <LogOut size={16} className={iconClass} />
            Sign out
          </button>

          {error && <p role="alert" className="px-2 py-1.5 text-xs text-red-600 dark:text-red-400">{error}</p>}
        </div>
      )}
    </div>
  );
}
