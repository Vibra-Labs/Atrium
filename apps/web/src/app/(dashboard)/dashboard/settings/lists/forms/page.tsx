"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useConfirm } from "@/components/confirm-modal";
import { SettingsLoading, listClass, primaryButton, rowAction, rowDelete } from "@/components/settings-ui";
import { useToast } from "@/components/toast";
import { FormBuilder } from "@/components/form-builder";
import { PageHeading } from "../../page-heading";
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
      <PageHeading
        title="Form templates"
        intro="Questionnaires you reuse. Send one from a project's Forms tab and tailor it for that project."
        action={
          !editing && (
            <button type="button" onClick={() => setEditing({ kind: "new" })} className={primaryButton}>
              New template
            </button>
          )
        }
      />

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
        <SettingsLoading className="h-16" />
      ) : templates.length === 0 ? (
        !editing && (
        <p className="text-sm text-[var(--muted-foreground)]">
          No templates yet. Create one here, or save a project&apos;s form as a template.
        </p>
        )
      ) : (
        <ul className={listClass}>
          {templates.map((t: FormTemplate) => (
            <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{t.title}</p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  {t.fields.length} {t.fields.length === 1 ? "question" : "questions"} · Updated{" "}
                  {new Date(t.updatedAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex shrink-0 gap-1">
                <button
                  aria-label={`Edit ${t.title}`}
                  onClick={() => setEditing({ kind: "edit", template: t })}
                  title="Edit"
                  className={rowAction}
                >
                  <Pencil size={14} />
                </button>
                <button
                  aria-label={`Delete ${t.title}`}
                  onClick={() => void handleDelete(t)}
                  title="Delete"
                  className={rowDelete}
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
