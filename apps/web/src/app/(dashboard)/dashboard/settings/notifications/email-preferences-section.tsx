"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { SettingsLoading, SettingsSection } from "@/components/settings-ui";
import { useToast } from "@/components/toast";

interface EmailPreferences {
  weeklyUpdateReminders: boolean;
  mondayDigest: boolean;
  /** Set when Atrium switched both emails off for inactivity. */
  scheduledEmailsPausedAt: string | null;
}

type EmailSwitch = "weeklyUpdateReminders" | "mondayDigest";

const OPTIONS: { key: EmailSwitch; label: string; hint: string; on: string; off: string }[] = [
  {
    key: "mondayDigest",
    label: "Monday digest",
    hint: "Tasks due this week, what clients did since last week, and overdue invoices. Skipped when there's nothing.",
    on: "Monday digest turned on",
    off: "Monday digest turned off",
  },
  {
    key: "weeklyUpdateReminders",
    label: "Friday reminder to send client updates",
    hint: "Lists client projects that went a week without an update, each with a drafted update ready to review.",
    on: "Friday reminders turned on",
    off: "Friday reminders turned off",
  },
];

/** Switches for the scheduled emails Atrium sends to owners and admins. */
export function EmailPreferencesSection(): React.ReactElement {
  const [prefs, setPrefs] = useState<EmailPreferences | null>(null);
  const [failed, setFailed] = useState<boolean>(false);
  const { success, error: showError } = useToast();

  useEffect(() => {
    apiFetch<EmailPreferences>("/email-preferences")
      .then(setPrefs)
      .catch((err: unknown) => {
        console.error("Failed to load email preferences", err);
        setFailed(true);
      });
  }, []);

  if (failed) {
    return <p className="text-sm text-[var(--muted-foreground)]">Couldn&apos;t load your notifications. Reload the page to try again.</p>;
  }
  if (!prefs) {
    return (
      <SettingsSection title="Email notifications">
        <SettingsLoading className="h-28" />
      </SettingsSection>
    );
  }

  const toggle = async (option: (typeof OPTIONS)[number], next: boolean): Promise<void> => {
    const previous: EmailPreferences = prefs;
    setPrefs({ ...prefs, [option.key]: next }); // reflect the click at once; revert if the save fails
    try {
      const saved = await apiFetch<EmailPreferences>("/email-preferences", {
        method: "PUT",
        body: JSON.stringify({ [option.key]: next }),
      });
      setPrefs(saved);
      success(next ? option.on : option.off);
    } catch (err) {
      console.error("Failed to save email preference", err);
      setPrefs(previous);
      showError(err instanceof Error ? err.message : "Failed to save setting");
    }
  };

  return (
    <SettingsSection title="Email notifications">
      {prefs.scheduledEmailsPausedAt && (
        <p className="text-sm text-[var(--muted-foreground)]">
          Paused on{" "}
          {new Date(prefs.scheduledEmailsPausedAt).toLocaleDateString("en-US", { month: "long", day: "numeric" })}{" "}
          because you hadn&apos;t used Atrium in a month. Turn either email back on to resume.
        </p>
      )}
      <div className="space-y-3">
        {OPTIONS.map((option) => (
          <label key={option.key} className="flex w-fit cursor-pointer items-start gap-3">
            <input
              type="checkbox"
              checked={prefs[option.key]}
              onChange={(e) => void toggle(option, e.target.checked)}
              className="mt-1"
            />
            <span className="text-sm">
              {option.label}
              <span className="block text-[var(--muted-foreground)]">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </SettingsSection>
  );
}
