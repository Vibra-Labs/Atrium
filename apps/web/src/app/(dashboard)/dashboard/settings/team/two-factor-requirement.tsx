"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api";
import { SettingsLoading, SettingsSection } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import type { TwoFactorStatus } from "@/components/two-factor/security-section";

/** "Require two-factor for staff" for the active workspace. Only the owner can change it. */
export function TwoFactorRequirement(): React.ReactElement | null {
  const { success, error: showError } = useToast();
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [required, setRequired] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    apiFetch<TwoFactorStatus>("/two-factor/status")
      .then((res) => {
        setStatus(res);
        setRequired(res.workspaceRequires);
      })
      .catch((err: unknown) => {
        console.error("Failed to load two-factor status", err);
        setFailed(true);
      });
  }, []);

  const toggle = async (next: boolean): Promise<void> => {
    setBusy(true);
    setRequired(next); // show the click at once; undone if the save fails
    try {
      await apiFetch("/two-factor/requirement", { method: "PUT", body: JSON.stringify({ required: next }) });
      success(next ? "Two-factor is now required for staff" : "Two-factor is no longer required for staff");
    } catch (err) {
      console.error("Failed to change the two-factor requirement", err);
      setRequired(!next);
      showError(err instanceof Error ? err.message : "Failed to save setting");
    } finally {
      setBusy(false);
    }
  };

  if (failed) return null;
  const readOnly: boolean = status !== null && !status.isOwner;
  const needsOwnFirst: boolean = status !== null && status.isOwner && !required && !status.enabled;

  return (
    <SettingsSection
      title="Require two-factor for staff"
      intro="Owners and admins of this workspace must use two-factor. Anyone without it is asked to set it up the next time they sign in. Clients are never required to."
    >
      {status ? (
        <div className="space-y-2">
          <label className={`flex w-fit items-center gap-3 text-sm ${needsOwnFirst || readOnly ? "opacity-50" : "cursor-pointer"}`}>
            <input
              type="checkbox"
              checked={required}
              disabled={busy || needsOwnFirst || readOnly}
              onChange={(e) => void toggle(e.target.checked)}
            />
            Require two-factor for owners and admins
          </label>
          {readOnly && <p className="text-xs text-[var(--muted-foreground)]">Only the owner can change this.</p>}
          {needsOwnFirst && (
            <p className="text-xs text-[var(--muted-foreground)]">
              Turn on two-factor for your own account first, in{" "}
              <Link href="/dashboard/settings/security" className="text-[var(--primary)] hover:underline">
                Sign-in and security
              </Link>
              .
            </p>
          )}
        </div>
      ) : (
        <SettingsLoading className="h-11" />
      )}
    </SettingsSection>
  );
}
