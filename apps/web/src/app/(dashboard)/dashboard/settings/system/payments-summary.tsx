"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { OwnerOnlyNote } from "@/components/owner-only";
import { SettingsLoading, SettingsSection } from "@/components/settings-ui";
import { useToast } from "@/components/toast";

/** What an admin may know about online payments: only whether they are on. The rest is the owner's. */
export function PaymentsSummary(): React.ReactElement {
  const { error: showError } = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    apiFetch<{ enabled: boolean }>("/payments/enabled")
      .then((data) => setEnabled(data.enabled))
      .catch((err: unknown) => {
        console.error("Failed to load whether online payments are on", err);
        showError("Couldn't load online payments");
      });
  }, [showError]);

  return (
    <SettingsSection title="Online payments">
      {enabled === null ? (
        <SettingsLoading className="h-5" />
      ) : (
        <p className="text-sm">
          {enabled ? "Online payments are on. Clients can pay invoices in the portal." : "Online payments are off."}
        </p>
      )}
      <OwnerOnlyNote>Only the owner can connect Stripe or change how clients pay.</OwnerOnlyNote>
    </SettingsSection>
  );
}
