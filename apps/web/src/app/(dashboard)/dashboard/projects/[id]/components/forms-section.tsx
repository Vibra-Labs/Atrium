"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";
import { FormBuilder } from "@/components/form-builder";
import { FormAnswer } from "@/components/form-answer";
import { FormHistory } from "./form-history";
import { answeredLabel, wasEdited, type AnswerFile, type FormContent, type FormField, type FormPayload } from "@/lib/form-builder";

interface ProjectForm extends FormContent {
  id: string;
  answers: Record<string, string> | null;
  submittedAt: string | null;
  createdAt: string;
  updatedAt: string;
  revisionCount: number;
  files: AnswerFile[];
}

interface FormTemplate extends FormContent {
  id: string;
}

/** What the builder starts from: blank, or a template's questions to tailor for this project. */
interface BuilderStart {
  initial?: FormContent;
}

/** Questionnaires the team sends the project's clients, and what they answered. */
export function FormsSection({ projectId, isArchived }: { projectId: string; isArchived: boolean }): React.ReactElement {
  const [forms, setForms] = useState<ProjectForm[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [builder, setBuilder] = useState<BuilderStart | null>(null);
  const [templates, setTemplates] = useState<FormTemplate[] | null>(null);
  const [pickingTemplate, setPickingTemplate] = useState<boolean>(false);
  // The form being saved as a template, so a double click doesn't save it twice.
  const [savingTemplateId, setSavingTemplateId] = useState<string | null>(null);
  const confirm = useConfirm();
  const { success, error: showError } = useToast();

  const load = useCallback(async (): Promise<void> => {
    try {
      setForms(await apiFetch<ProjectForm[]>(`/forms/project/${projectId}`));
    } catch (err) {
      console.error("Failed to load forms", err);
      setForms([]);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openTemplatePicker = async (): Promise<void> => {
    setPickingTemplate(true);
    try {
      setTemplates(await apiFetch<FormTemplate[]>("/form-templates"));
    } catch (err) {
      console.error("Failed to load form templates", err);
      setTemplates([]);
      showError(err instanceof Error ? err.message : "Failed to load templates");
    }
  };

  const applyTemplate = (templateId: string): void => {
    const template: FormTemplate | undefined = templates?.find((t: FormTemplate) => t.id === templateId);
    if (!template) return;
    setPickingTemplate(false);
    setBuilder({ initial: template });
  };

  const handleCreate = async (payload: FormPayload): Promise<void> => {
    try {
      await apiFetch("/forms", { method: "POST", body: JSON.stringify({ projectId, ...payload }) });
      setBuilder(null);
      success("Form sent to the client");
      void load();
    } catch (err) {
      console.error("Failed to create form", err);
      showError(err instanceof Error ? err.message : "Failed to create form");
    }
  };

  const handleSaveAsTemplate = async (form: ProjectForm): Promise<void> => {
    if (savingTemplateId) return;
    setSavingTemplateId(form.id);
    try {
      await apiFetch("/form-templates", {
        method: "POST",
        body: JSON.stringify({
          title: form.title,
          description: form.description ?? undefined,
          fields: form.fields.map(({ label, type, required, options }: FormField) => ({ label, type, required, options })),
        }),
      });
      success("Saved as a template");
    } catch (err) {
      console.error("Failed to save form as a template", err);
      showError(err instanceof Error ? err.message : "Failed to save as a template");
    } finally {
      setSavingTemplateId(null);
    }
  };

  const handleDelete = async (form: ProjectForm): Promise<void> => {
    const ok: boolean = await confirm({
      title: "Delete form",
      message: `Delete "${form.title}"${form.submittedAt ? " and the client's answers" : ""}? This cannot be undone.`,
      confirmLabel: "Delete",
      variant: "danger",
    });
    if (!ok) return;
    try {
      await apiFetch(`/forms/${form.id}`, { method: "DELETE" });
      success("Form deleted");
      void load();
    } catch (err) {
      console.error("Failed to delete form", err);
      showError(err instanceof Error ? err.message : "Failed to delete form");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">Forms</h2>
          <p className="text-sm text-[var(--muted-foreground)]">
            Questionnaires your client fills in from their portal: intake, briefs, feedback.
          </p>
        </div>
        {!isArchived && !builder && (
          <div className="flex gap-2 shrink-0">
            <button
              onClick={() => void openTemplatePicker()}
              className="whitespace-nowrap px-3 py-1.5 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)]"
            >
              Use a template
            </button>
            <button
              onClick={() => {
                setPickingTemplate(false);
                setBuilder({});
              }}
              className="flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90"
            >
              <Plus size={14} />
              New form
            </button>
          </div>
        )}
      </div>

      {pickingTemplate && !builder && (
        <div className="border border-[var(--border)] rounded-xl p-4 space-y-2">
          {templates === null ? (
            <div className="h-9 bg-[var(--muted)] rounded-lg animate-pulse" />
          ) : templates.length === 0 ? (
            <p className="text-sm text-[var(--muted-foreground)]">
              No templates yet.{" "}
              <Link href="/dashboard/settings/lists/forms" className="text-[var(--primary)] hover:underline">
                Create one in Settings
              </Link>
              .
            </p>
          ) : (
            <select
              aria-label="Template"
              defaultValue=""
              onChange={(e) => applyTemplate(e.target.value)}
              className="w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
            >
              <option value="" disabled>
                Choose a template
              </option>
              {templates.map((t: FormTemplate) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
          <div className="flex items-center gap-4">
            <button onClick={() => setPickingTemplate(false)} className="text-sm text-[var(--muted-foreground)] hover:underline">
              Cancel
            </button>
            {templates !== null && templates.length > 0 && (
              <Link href="/dashboard/settings/lists/forms" className="text-sm text-[var(--primary)] hover:underline">
                Manage templates
              </Link>
            )}
          </div>
        </div>
      )}

      {builder && (
        <FormBuilder
          initial={builder.initial}
          submitLabel="Create form"
          savingLabel="Creating..."
          onSubmit={handleCreate}
          onCancel={() => setBuilder(null)}
        />
      )}

      {forms === null ? (
        <div className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />
      ) : forms.length === 0 && !builder ? (
        <p className="text-sm text-[var(--muted-foreground)]">No forms yet.</p>
      ) : (
        <ul className="space-y-2">
          {forms.map((form: ProjectForm) => {
            const open: boolean = expandedId === form.id;
            return (
              <li key={form.id} className="border border-[var(--border)] rounded-lg">
                <div className="flex items-center justify-between p-3 gap-2">
                  <button
                    onClick={() => setExpandedId(open ? null : form.id)}
                    className="flex items-center gap-2 text-left min-w-0"
                  >
                    {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span className="text-sm font-medium truncate">{form.title}</span>
                  </button>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="text-xs text-[var(--muted-foreground)]">
                      {form.submittedAt
                        ? answeredLabel({ submittedAt: form.submittedAt, updatedAt: form.updatedAt, revisionCount: form.revisionCount })
                        : "Waiting for the client"}
                    </span>
                    <button
                      onClick={() => void handleSaveAsTemplate(form)}
                      disabled={savingTemplateId !== null}
                      className="text-xs text-[var(--primary)] hover:underline disabled:opacity-50"
                    >
                      Save as template
                    </button>
                    {!isArchived && (
                      <button
                        aria-label={`Delete ${form.title}`}
                        onClick={() => void handleDelete(form)}
                        className="text-[var(--muted-foreground)] hover:text-red-500"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
                {open && (
                  <dl className="px-9 pb-3 space-y-2">
                    {form.fields.map((field: FormField) => (
                      <div key={field.id}>
                        <dt className="text-xs text-[var(--muted-foreground)]">{field.label}</dt>
                        <FormAnswer
                          field={field}
                          value={form.answers?.[field.id]}
                          files={form.files}
                          emptyText={form.submittedAt ? "No answer" : "Not answered yet"}
                        />
                      </div>
                    ))}
                    {wasEdited(form) && (
                      <FormHistory formId={form.id} fields={form.fields} />
                    )}
                  </dl>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
