"use client";

import { Pencil } from "lucide-react";
import { FormAnswer } from "@/components/form-answer";
import type { AnswerFile, FormField } from "@/lib/form-builder";

interface ReviewScreenProps {
  fields: FormField[];
  answers: Record<string, string>;
  files: AnswerFile[];
  editing: boolean;
  sending: boolean;
  disabled: boolean;
  error: string | null;
  /** Shown above the answers, e.g. when someone else answered meanwhile. */
  banner?: React.ReactNode;
  onEdit: (index: number) => void;
  onSend: () => void;
}

/** Every answer before it's sent, each one a click away from being changed. */
export function ReviewScreen({
  fields,
  answers,
  files,
  editing,
  sending,
  disabled,
  error,
  banner,
  onEdit,
  onSend,
}: ReviewScreenProps): React.ReactElement {
  return (
    <section aria-label="Review your answers" className="space-y-6">
      <div>
        <p className="text-xs font-bold tracking-widest uppercase text-[var(--primary)]">Almost done</p>
        {/* Focus lands here, not on Send, so a second Enter from the last question can't send. */}
        <h2 tabIndex={-1} autoFocus className="font-serif text-3xl sm:text-4xl mt-2 focus:outline-none">
          Review your answers
        </h2>
      </div>
      {banner}
      <dl className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
        {fields.map((field: FormField, i: number) => (
          <div key={field.id} className="flex items-start gap-4 py-4">
            <div className="flex-1 min-w-0 space-y-1">
              <dt className="text-sm text-[var(--muted-foreground)]">
                <span className="tabular-nums mr-2">{String(i + 1).padStart(2, "0")}</span>
                {field.label}
              </dt>
              <FormAnswer field={field} value={answers[field.id]} files={files} emptyText="Skipped" />
            </div>
            <button
              type="button"
              onClick={() => onEdit(i)}
              aria-label={`Change ${field.label}`}
              className="shrink-0 p-2 rounded-lg text-[var(--muted-foreground)] hover:text-[var(--primary)] hover:bg-[var(--muted)]"
            >
              <Pencil size={16} />
            </button>
          </div>
        ))}
      </dl>
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={onSend}
        disabled={disabled || sending}
        className="px-6 py-3 rounded-xl bg-[var(--primary)] text-white font-semibold text-base hover:opacity-90 disabled:opacity-50"
      >
        {sending ? "Sending…" : editing ? "Send changes" : "Send answers"}
      </button>
    </section>
  );
}
