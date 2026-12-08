"use client";

import { useState } from "react";
import { X } from "lucide-react";
import {
  EMPTY_QUESTION,
  MAX_QUESTIONS,
  TYPE_LABELS,
  canSave,
  toDraft,
  toPayload,
  type DraftQuestion,
  type FieldType,
  type FormContent,
  type FormDraft,
  type FormPayload,
} from "@/lib/form-builder";

const inputClass: string =
  "w-full px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm";

interface FormBuilderProps {
  /** Starting content, e.g. a template being used or edited. Empty when omitted. */
  initial?: FormContent;
  submitLabel: string;
  savingLabel: string;
  descriptionPlaceholder?: string;
  onSubmit: (payload: FormPayload) => Promise<void>;
  onCancel: () => void;
}

function startingDraft(initial: FormContent | undefined): FormDraft {
  if (initial && initial.fields.length > 0) return toDraft(initial);
  return { title: initial?.title ?? "", description: initial?.description ?? "", questions: [{ ...EMPTY_QUESTION }] };
}

/** Title, note and questions for a project form or a workspace template. */
export function FormBuilder({
  initial,
  submitLabel,
  savingLabel,
  descriptionPlaceholder = "A note for your client (optional)",
  onSubmit,
  onCancel,
}: FormBuilderProps): React.ReactElement {
  const [draft] = useState<FormDraft>(() => startingDraft(initial));
  const [title, setTitle] = useState<string>(draft.title);
  const [description, setDescription] = useState<string>(draft.description);
  const [questions, setQuestions] = useState<DraftQuestion[]>(draft.questions);
  const [saving, setSaving] = useState<boolean>(false);

  const updateQuestion = (index: number, patch: Partial<DraftQuestion>): void => {
    setQuestions((prev: DraftQuestion[]) => prev.map((q, i) => (i === index ? { ...q, ...patch } : q)));
  };

  const handleSubmit = async (): Promise<void> => {
    setSaving(true);
    try {
      await onSubmit(toPayload(title, description, questions));
    } catch (err) {
      // Callers show their own error; this keeps a missed one from going unnoticed.
      console.error("Failed to save the form", err);
    } finally {
      setSaving(false);
    }
  };

  return (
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
        placeholder={descriptionPlaceholder}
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
          disabled={questions.length >= MAX_QUESTIONS}
          className="text-sm text-[var(--primary)] hover:underline disabled:opacity-50"
        >
          Add question
        </button>
        <div className="flex gap-2">
          <button onClick={onCancel} className="px-3 py-1.5 text-sm rounded-lg border border-[var(--border)]">
            Cancel
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={!canSave(title, questions) || saving}
            className="px-3 py-1.5 text-sm rounded-lg bg-[var(--primary)] text-white disabled:opacity-50"
          >
            {saving ? savingLabel : submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
