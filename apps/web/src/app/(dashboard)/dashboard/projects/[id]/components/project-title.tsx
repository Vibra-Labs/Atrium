"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Pencil } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface ProjectTitleProps {
  projectId: string;
  name: string;
  editable: boolean;
  onSaved: (name: string) => void;
}

export function ProjectTitle({ projectId, name, editable, onSaved }: ProjectTitleProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  function close() {
    setDraft(null);
    setError("");
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = draft?.trim();
    if (!editable || saving || !next || next.length > 255) return;
    if (next === name) return close();
    setSaving(true);
    setError("");
    try {
      const updated = await apiFetch<{ name: string }>(`/projects/${projectId}`, {
        method: "PUT",
        body: JSON.stringify({ name: next }),
      });
      onSaved(updated.name);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rename project. Try again.");
      requestAnimationFrame(() => input.current?.focus());
    } finally {
      setSaving(false);
    }
  }

  if (!editable || draft === null) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--foreground)] [overflow-wrap:anywhere]">
          {name}
        </h1>
        {editable && (
          <button
            ref={trigger}
            type="button"
            aria-label="Rename project"
            title="Rename"
            onClick={() => setDraft(name)}
            className="inline-flex items-center justify-center p-2 rounded-lg text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] transition-colors"
          >
            <Pencil size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  const blank = !draft.trim();
  return (
    <form aria-label="Rename project" onSubmit={save} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) close();
    }}>
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          autoFocus
          aria-label="Project name"
          aria-invalid={blank}
          aria-describedby={blank || error ? "project-name-error" : undefined}
          className="min-w-0 flex-1 w-full sm:w-80 bg-[var(--background)] text-lg font-semibold border border-[var(--border)] rounded-lg px-3 py-2"
          value={draft}
          maxLength={255}
          required
          disabled={saving}
          onChange={(event) => { setDraft(event.target.value); setError(""); }}
        />
        <button type="submit" disabled={saving || blank} className="bg-[var(--primary)] text-white text-sm font-semibold rounded-lg px-3 py-2 disabled:opacity-50">
          {saving ? "Saving..." : "Save"}
        </button>
        <button type="button" onClick={close} disabled={saving} className="text-sm rounded-lg px-3 py-2 hover:bg-[var(--muted)]">
          Cancel
        </button>
      </div>
      {(blank || error) && (
        <p id="project-name-error" role="alert" className="text-sm mt-1 text-red-600">
          {blank ? "Enter a project name." : error}
        </p>
      )}
    </form>
  );
}
