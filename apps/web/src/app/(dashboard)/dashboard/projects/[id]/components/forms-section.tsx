"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useConfirm } from "@/components/confirm-modal";
import { useToast } from "@/components/toast";

type FieldType = "text" | "textarea" | "select" | "date";

interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

interface ProjectForm {
  id: string;
  title: string;
  description: string | null;
  fields: FormField[];
  answers: Record<string, string> | null;
  submittedAt: string | null;
  createdAt: string;
}

interface DraftQuestion {
  label: string;
  type: FieldType;
  required: boolean;
  options: string;
}

const TYPE_LABELS: Record<FieldType, string> = {
  text: "Short answer",
  textarea: "Paragraph",
  select: "Choice",
  date: "Date",
};

const EMPTY_QUESTION: DraftQuestion = { label: "", type: "text", required: false, options: "" };

const inputClass: string =
  "w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm";

/** Questionnaires the team sends the project's clients, and what they answered. */
export function FormsSection({ projectId, isArchived }: { projectId: string; isArchived: boolean }): React.ReactElement {
  const [forms, setForms] = useState<ProjectForm[] | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);
  const [title, setTitle] = useState<string>("");
  const [description, setDescription] = useState<string>("");
  const [questions, setQuestions] = useState<DraftQuestion[]>([{ ...EMPTY_QUESTION }]);
  const [saving, setSaving] = useState<boolean>(false);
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

  const updateQuestion = (index: number, patch: Partial<DraftQuestion>): void => {
    setQuestions((prev: DraftQuestion[]) => prev.map((q, i) => (i === index ? { ...q, ...patch } : q)));
  };

  const resetBuilder = (): void => {
    setCreating(false);
    setTitle("");
    setDescription("");
    setQuestions([{ ...EMPTY_QUESTION }]);
  };

  const handleCreate = async (): Promise<void> => {
    setSaving(true);
    try {
      await apiFetch("/forms", {
        method: "POST",
        body: JSON.stringify({
          projectId,
          title,
          description: description || undefined,
          fields: questions.map((q: DraftQuestion) => ({
            label: q.label,
            type: q.type,
            required: q.required,
            ...(q.type === "select"
              ? { options: q.options.split("\n").map((o: string) => o.trim()).filter(Boolean) }
              : {}),
          })),
        }),
      });
      resetBuilder();
      success("Form sent to the client");
      void load();
    } catch (err) {
      console.error("Failed to create form", err);
      showError(err instanceof Error ? err.message : "Failed to create form");
    } finally {
      setSaving(false);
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

  const canCreate: boolean =
    title.trim() !== "" &&
    questions.every((q: DraftQuestion) => q.label.trim() !== "" && (q.type !== "select" || q.options.trim() !== ""));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold">Forms</h2>
          <p className="text-sm text-[var(--muted-foreground)]">
            Questionnaires your client fills in from their portal: intake, briefs, feedback.
          </p>
        </div>
        {!isArchived && !creating && (
          <button
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90"
          >
            <Plus size={14} />
            New form
          </button>
        )}
      </div>

      {creating && (
        <div className="border border-[var(--border)] rounded-xl p-4 space-y-4">
          <input
            aria-label="Form title"
            placeholder="Form title, e.g. Kickoff questionnaire"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            className={inputClass}
          />
          <textarea
            aria-label="Form description"
            placeholder="A note for your client (optional)"
            value={description}
            maxLength={2000}
            rows={2}
            onChange={(e) => setDescription(e.target.value)}
            className={inputClass}
          />
          {questions.map((q: DraftQuestion, i: number) => (
            <div key={i} className="space-y-2 border-t border-[var(--border)] pt-3">
              <div className="flex gap-2">
                <input
                  aria-label={`Question ${i + 1}`}
                  placeholder={`Question ${i + 1}`}
                  value={q.label}
                  maxLength={200}
                  onChange={(e) => updateQuestion(i, { label: e.target.value })}
                  className={inputClass}
                />
                <select
                  aria-label={`Answer type for question ${i + 1}`}
                  value={q.type}
                  onChange={(e) => updateQuestion(i, { type: e.target.value as FieldType })}
                  className="px-2 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm"
                >
                  {(Object.keys(TYPE_LABELS) as FieldType[]).map((t: FieldType) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
                {questions.length > 1 && (
                  <button
                    aria-label={`Remove question ${i + 1}`}
                    onClick={() => setQuestions((prev: DraftQuestion[]) => prev.filter((_, j) => j !== i))}
                    className="p-2 text-[var(--muted-foreground)] hover:text-red-500"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {q.type === "select" && (
                <textarea
                  aria-label={`Options for question ${i + 1}`}
                  placeholder="One option per line"
                  value={q.options}
                  rows={3}
                  onChange={(e) => updateQuestion(i, { options: e.target.value })}
                  className={inputClass}
                />
              )}
              <label className="flex items-center gap-2 text-sm text-[var(--muted-foreground)]">
                <input
                  type="checkbox"
                  checked={q.required}
                  onChange={(e) => updateQuestion(i, { required: e.target.checked })}
                />
                Required
              </label>
            </div>
          ))}
          <div className="flex items-center justify-between pt-2">
            <button
              onClick={() => setQuestions((prev: DraftQuestion[]) => [...prev, { ...EMPTY_QUESTION }])}
              disabled={questions.length >= 50}
              className="text-sm text-[var(--primary)] hover:underline disabled:opacity-50"
            >
              Add question
            </button>
            <div className="flex gap-2">
              <button onClick={resetBuilder} className="px-3 py-1.5 text-sm rounded-lg border border-[var(--border)]">
                Cancel
              </button>
              <button
                onClick={() => void handleCreate()}
                disabled={!canCreate || saving}
                className="px-3 py-1.5 text-sm rounded-lg bg-[var(--primary)] text-white disabled:opacity-50"
              >
                {saving ? "Creating..." : "Create form"}
              </button>
            </div>
          </div>
        </div>
      )}

      {forms === null ? (
        <div className="h-16 bg-[var(--muted)] rounded-lg animate-pulse" />
      ) : forms.length === 0 && !creating ? (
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
                        ? `Answered ${new Date(form.submittedAt).toLocaleDateString()}`
                        : "Waiting for the client"}
                    </span>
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
                        <dd className="text-sm whitespace-pre-wrap">
                          {form.answers?.[field.id] ?? (form.submittedAt ? "No answer" : "Not answered yet")}
                        </dd>
                      </div>
                    ))}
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
