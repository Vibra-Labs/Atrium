"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { useSession } from "@/lib/session-context";
import { Field, SettingsSection, dangerButton, inputClass } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { SaveOnEnter, useUnsavedPart } from "../unsaved-changes";
import { useConfirm } from "@/components/confirm-modal";
import type { DeletionInfo } from "@atrium/shared";

export function ProfileSection(): React.ReactElement {
  const router = useRouter();
  const { error: showError } = useToast();
  const confirm = useConfirm();
  const { userName } = useSession();
  const [savedName, setSavedName] = useState<string>(userName);
  const [name, setName] = useState<string>(userName);

  const [deleting, setDeleting] = useState<boolean>(false);
  const [deletePassword, setDeletePassword] = useState<string>("");
  const [deletionInfo, setDeletionInfo] = useState<DeletionInfo | null>(null);

  useEffect(() => {
    apiFetch<DeletionInfo>("/account/deletion-info")
      .then(setDeletionInfo)
      .catch((err) => console.error(err));
  }, []);

  const save = async (): Promise<void> => {
    const next: string = name.trim();
    if (!next) throw new Error("Enter your name");
    await apiFetch("/auth/update-user", { method: "POST", body: JSON.stringify({ name: next }) });
    setSavedName(next);
    setName((current) => (current === name ? next : current));
    router.refresh();
  };

  useUnsavedPart({ dirty: name !== savedName, label: "name", save, discard: () => setName(savedName) });

  const handleDeleteAccount = async (): Promise<void> => {
    if (!deletePassword) {
      showError("Enter your password to confirm account deletion.");
      return;
    }

    const orgsToDelete = deletionInfo?.ownedOrganizations.filter((o) => o.isSoleOwner) || [];
    const orgName = orgsToDelete[0]?.name;

    const message = orgName
      ? `This will permanently delete your account and your workspace "${orgName}" including all its projects, files, invoices, and client access. This action cannot be undone.`
      : "This will permanently delete your account and all associated data. This action cannot be undone.";

    const confirmText = orgName ? `DELETE ${orgName}` : "DELETE";

    const confirmed = await confirm({
      title: "Delete account",
      message,
      confirmLabel: "Delete account",
      confirmText,
      variant: "danger",
    });
    if (!confirmed) return;

    setDeleting(true);
    try {
      await apiFetch("/account", {
        method: "DELETE",
        body: JSON.stringify({ password: deletePassword }),
      });
      window.location.href = "/login";
    } catch (err) {
      showError(err instanceof Error ? err.message : "Failed to delete account");
      setDeletePassword("");
    } finally {
      setDeleting(false);
    }
  };

  const isOwner = deletionInfo !== null && deletionInfo.ownedOrganizations.length > 0;

  return (
    <div className="space-y-8">
      <SettingsSection>
        <SaveOnEnter>
          <Field id="profile-name" label="Name">
            <input
              id="profile-name"
              type="text"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
            />
          </Field>
        </SaveOnEnter>
      </SettingsSection>

      <SettingsSection
        title="Danger zone"
        intro={
          isOwner
            ? "Permanently delete your account and your workspace. All projects, files, invoices, and client access will be removed."
            : "Permanently delete your account. You will be removed from this workspace and lose access to all projects."
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void handleDeleteAccount();
          }}
        >
          <Field id="delete-password" label="Enter your password to confirm">
            <input
              id="delete-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
              placeholder="Your current password"
              className={inputClass}
            />
          </Field>
          <button type="submit" disabled={deleting || !deletePassword} className={dangerButton}>
            {deleting ? "Deleting..." : "Delete account"}
          </button>
        </form>
      </SettingsSection>
    </div>
  );
}
