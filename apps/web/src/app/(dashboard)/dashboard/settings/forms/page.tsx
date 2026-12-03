"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";
import { FormBuilder } from "@/components/form-builder";
import type { FormContent, FormPayload } from "@/lib/form-builder";

interface FormTemplate extends FormContent {
  id: string;
  updatedAt: string;
}

/** Which template the builder is open on: a new one, or an existing one being edited. */
type Editing = { kind: "new" } | { kind: "edit"; template: FormTemplate };

/** Workspace questionnaires the team reuses on projects. */
export default function FormTemplatesPage(): React.ReactElement {
  const [templates, setTemplates] = useState<FormTemplate[] | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const confirm = useConfirm();
  const { success, error: showError } = useToast();

  const load = useCallback(async (): Promise<void> => {
    try {
      setTemplates(await apiFetch<FormTemplate[]>("/form-templates"));
    } catch (err) {
      console.error("Failed to load form templates", err);
      setTemplates([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (payload: FormPayload): Promise<void> => {
    if (!editing) return;
    const isNew: boolean = editing.kind === "new";
    const url: string = editing.kind === "edit" ? `/form-templates/${editing.template.id}` : "/form-templates";
    try {
      await apiFetch(url, {
        method: isNew ? "POST" : "PUT",
        body: JSON.stringify(payload),
      });
      setEditing(null);
      success(isNew ? "Template created" : "Template saved");
      void load();
    } catch (err) {
      console.error("Failed to save form template", err);
      showError(err instanceof Error ? err.message : "Failed to save template");
    }
  };

  const handleDelete = async (template: FormTemplate): Promise<void> => {
    const ok: boolean = await confirm({
      title: "Delete template",
      message: `Delete "${template.title}"? Forms already sent aren't affected.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/form-templates/${template.id}`, { method: "DELETE" });
      success("Template deleted");
      void load();
    } catch (err) {
      console.error("Failed to delete form template", err);
      showError(err instanceof Error ? err.message : "Failed to delete template");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--foreground)]">Form templates</h1>
          <p className="text-sm text-[var(--muted-foreground)]">
            Questionnaires you reuse. Send one from a project&apos;s Forms tab and tailor it for that project.
          </p>
        </div>
        {!editing && (
          <button
            onClick={() => setEditing({ kind: "new" })}
            className="flex items-center gap-1.5 px-3 py-2 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90 transition-colors"
          >
            <Plus size={14} /> New template
          </button>
        )}
      </div>

      {editing && (
        <FormBuilder
          key={editing.kind === "new" ? "new" : editing.template.id}
          initial={editing.kind === "edit" ? editing.template : undefined}
          submitLabel={editing.kind === "new" ? "Create template" : "Save template"}
          savingLabel="Saving..."
          descriptionPlaceholder="A note for clients who get this form (optional)"
          onSubmit={handleSave}
          onCancel={() => setEditing(null)}
        />
      )}

      {templates === null ? (
        <div className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />
      ) : templates.length === 0 && !editing ? (
        <p className="text-sm text-[var(--muted-foreground)]">
          No templates yet. Create one here, or save a project&apos;s form as a template.
        </p>
      ) : (
        <ul className="space-y-2">
          {templates.map((t: FormTemplate) => (
            <li key={t.id} className="flex items-center justify-between gap-3 p-3 border border-[var(--border)] rounded-lg">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{t.title}</p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {t.fields.length} {t.fields.length === 1 ? "question" : "questions"} · Updated{" "}
                  {new Date(t.updatedAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <button
                  aria-label={`Edit ${t.title}`}
                  onClick={() => setEditing({ kind: "edit", template: t })}
                  className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  <Pencil size={14} />
                </button>
                <button
                  aria-label={`Delete ${t.title}`}
                  onClick={() => void handleDelete(t)}
                  className="text-[var(--muted-foreground)] hover:text-red-500"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
