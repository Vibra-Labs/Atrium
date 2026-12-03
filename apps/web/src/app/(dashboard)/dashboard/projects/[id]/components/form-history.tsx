"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { FormAnswer } from "@/components/form-answer";
import {
  revisionChanges,
  type AnswerChange,
  type AnswerFile,
  type FormField,
  type FormRevision,
  type RevisionEdit,
} from "@/lib/form-builder";

interface RevisionsResponse {
  revisions: FormRevision[];
  files: AnswerFile[];
  /** Older versions were left out. */
  truncated: boolean;
}

/** What the client changed after first answering, loaded when the team asks for it. */
export function FormHistory({ formId, fields }: { formId: string; fields: FormField[] }): React.ReactElement {
  const [history, setHistory] = useState<{
    entries: RevisionEdit[];
    files: AnswerFile[];
    truncated: boolean;
  } | null>(null);
  const [open, setOpen] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (): Promise<void> => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (history) return;
    try {
      const res: RevisionsResponse = await apiFetch<RevisionsResponse>(`/forms/${formId}/revisions`);
      setHistory({ entries: revisionChanges(fields, res.revisions), files: res.files, truncated: res.truncated });
    } catch (err) {
      console.error("Failed to load form history", err);
      setError(err instanceof Error ? err.message : "Couldn't load earlier answers");
    }
  };

  return (
    <div className="pt-1">
      <button onClick={() => void toggle()} aria-expanded={open} className="text-xs text-[var(--primary)] hover:underline">
        {open ? "Hide earlier answers" : "Show earlier answers"}
      </button>
      {open && (
        <div className="mt-2 space-y-3">
          {error && <p className="text-xs text-red-500">{error}</p>}
          {!error && !history && <div className="h-10 bg-[var(--muted)] rounded-lg animate-pulse" />}
          {history?.truncated && (
            <p className="text-xs text-[var(--muted-foreground)]">Showing the latest {history.entries.length} changes.</p>
          )}
          {history?.entries.length === 0 && (
            <p className="text-xs text-[var(--muted-foreground)]">No earlier answers were kept for this form.</p>
          )}
          {history?.entries.map(({ revision, changes }) => (
            <div key={revision.id} className="border-l-2 border-[var(--border)] pl-3 space-y-2">
              <p className="text-xs text-[var(--muted-foreground)]">
                {new Date(revision.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                {revision.savedBy?.name ?? "A former client"} changed
              </p>
              {changes.map((c: AnswerChange) => (
                <div key={c.field.id}>
                  <p className="text-xs font-medium">{c.field.label}</p>
                  <dl className="grid grid-cols-[3.5rem_1fr] gap-x-2 text-sm">
                    <dt className="text-xs text-[var(--muted-foreground)] pt-0.5">Before</dt>
                    <FormAnswer field={c.field} value={c.before} files={history.files} emptyText="No answer" />
                    <dt className="text-xs text-[var(--muted-foreground)] pt-0.5">After</dt>
                    <FormAnswer field={c.field} value={c.after} files={history.files} emptyText="No answer" />
                  </dl>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
