"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Field, SettingsLoading, inputClass } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { SaveOnEnter, useUnsavedPart } from "../unsaved-changes";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "";

/** The company name; onChange lets the preview beside it follow along. */
export function CompanyNameSection({ onChange }: { onChange: (name: string) => void }): React.ReactElement {
  const [saved, setSaved] = useState<string>("");
  const [name, setName] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const router = useRouter();
  const { error: showError } = useToast();

  useEffect(() => {
    fetch(`${API_URL}/api/organization/current`, { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((org: { name?: string } | null) => {
        setSaved(org?.name ?? "");
        setName(org?.name ?? "");
      })
      .catch((err) => {
        console.error("Failed to load workspace", err);
        showError(err instanceof Error ? err.message : "Failed to load workspace");
      })
      .finally(() => setLoading(false));
  }, [showError]);

  const change = (next: string): void => {
    setName(next);
    onChange(next.trim());
  };

  const save = async (): Promise<void> => {
    const next: string = name.trim();
    if (!next) throw new Error("Enter a company name");
    const res = await fetch(`${API_URL}/api/auth/organization/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: { name: next } }),
      credentials: "include",
    });
    if (!res.ok) throw new Error("The server didn't accept the change");
    setSaved(next);
    setName((current) => (current === name ? next : current));
    router.refresh();
  };

  useUnsavedPart({ dirty: name !== saved, label: "company name", save, discard: () => change(saved) });

  if (loading) return <SettingsLoading className="h-20" />;

  return (
    <SaveOnEnter>
      <Field id="company-name" label="Company name" hint="Displayed in the sidebar and client portal header.">
        <input
          id="company-name"
          type="text"
          value={name}
          onChange={(e) => change(e.target.value)}
          placeholder="Your company name"
          className={inputClass}
        />
      </Field>
    </SaveOnEnter>
  );
}
