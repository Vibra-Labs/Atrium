"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { Field, SettingsLoading, SettingsSection, inputClass, primaryButton } from "@/components/settings-ui";
import { useToast } from "@/components/toast";

/** Change the signed-in user's password, or set a first one. */
export function PasswordSection(): React.ReactElement {
  const { success, error: showError } = useToast();
  // Someone without a password (joined by link, or whose pre-confirmation sign-in methods were removed)
  // sets a first one without a current password. Null until we know.
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const linkOnly: boolean = hasPassword === false;
  const [currentPassword, setCurrentPassword] = useState<string>("");
  const [newPassword, setNewPassword] = useState<string>("");
  const [confirmPassword, setConfirmPassword] = useState<string>("");
  const [saving, setSaving] = useState<boolean>(false);

  useEffect(() => {
    apiFetch<{ hasPassword: boolean }>("/account/password")
      .then((res) => setHasPassword(res.hasPassword))
      .catch((err: unknown) => {
        console.error("Could not load password status", err);
        setHasPassword(true);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (newPassword.length < 8) {
      showError("Password must be at least 8 characters");
      return;
    }
    if (newPassword !== confirmPassword) {
      showError("Passwords do not match");
      return;
    }
    setSaving(true);
    try {
      if (linkOnly) {
        await apiFetch("/account/password", { method: "POST", body: JSON.stringify({ newPassword }) });
        success("Password set");
        setHasPassword(true);
      } else {
        await apiFetch("/auth/change-password", {
          method: "POST",
          body: JSON.stringify({ currentPassword, newPassword }),
        });
        success("Password changed");
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    } catch (err) {
      console.error("Failed to change password", err);
      showError(err instanceof Error ? err.message : "Failed to change password");
    } finally {
      setSaving(false);
    }
  };

  if (hasPassword === null) {
    return (
      <SettingsSection title="Change password">
        <SettingsLoading className="h-64" />
      </SettingsSection>
    );
  }

  return (
    <SettingsSection
      title={linkOnly ? "Set a password" : "Change password"}
      intro={linkOnly && "You don't have a password yet. Add one if you'd also like to sign in with it."}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {!linkOnly && (
          <Field id="current-password" label="Current password">
            <input
              id="current-password"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
              className={inputClass}
            />
          </Field>
        )}
        <Field id="new-password" label="New password" hint="At least 8 characters.">
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            minLength={8}
            className={inputClass}
          />
        </Field>
        <Field id="confirm-password" label="Confirm new password">
          <input
            id="confirm-password"
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            className={inputClass}
          />
        </Field>
        <button type="submit" disabled={saving} className={primaryButton}>
          {linkOnly ? "Set password" : "Change password"}
        </button>
      </form>
    </SettingsSection>
  );
}
