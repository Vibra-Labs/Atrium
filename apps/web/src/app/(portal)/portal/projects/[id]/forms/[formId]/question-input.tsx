"use client";

import { optionLetter } from "@/lib/guided-form";
import type { FormField } from "@/lib/form-builder";

const bigInput: string =
  "w-full bg-transparent border-0 border-b-2 border-[var(--border)] focus:border-[var(--primary)] focus:outline-none py-2 text-xl sm:text-2xl placeholder:text-[var(--muted-foreground)]/60 disabled:opacity-60";

interface QuestionInputProps {
  field: FormField;
  inputId: string;
  labelId: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  /** A choice was picked: the form moves on after a short beat. */
  onPicked: (value: string) => void;
}

/** The answer box for one question: text, paragraph, choice or date. */
export function QuestionInput({
  field,
  inputId,
  labelId,
  value,
  disabled,
  onChange,
  onPicked,
}: QuestionInputProps): React.ReactElement {
  if (field.type === "textarea") {
    return (
      <textarea
        id={inputId}
        value={value}
        disabled={disabled}
        autoFocus
        rows={4}
        maxLength={10000}
        placeholder="Type your answer here…"
        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
        className={`${bigInput} resize-none text-lg sm:text-xl`}
      />
    );
  }
  if (field.type === "select") {
    const options: string[] = field.options ?? [];
    return (
      <div role="radiogroup" aria-labelledby={labelId} className="grid gap-2 max-h-[50vh] overflow-y-auto pr-1">
        {options.map((option: string, i: number) => {
          const letter: string | null = optionLetter(i);
          const checked: boolean = value === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={checked}
              disabled={disabled}
              autoFocus={checked || (!value && i === 0)}
              onClick={() => onPicked(option)}
              className={`flex items-center gap-3 w-full text-left px-4 py-3 rounded-xl border text-base sm:text-lg transition-colors disabled:opacity-60 ${
                checked
                  ? "border-[var(--primary)] bg-[var(--primary)]/10"
                  : "border-[var(--border)] hover:border-[var(--primary)]/60"
              }`}
            >
              {letter && (
                <span
                  aria-hidden="true"
                  className={`inline-grid place-items-center w-7 h-7 rounded-md border text-xs font-bold shrink-0 ${
                    checked ? "bg-[var(--primary)] border-[var(--primary)] text-white" : "border-[var(--border)]"
                  }`}
                >
                  {letter}
                </span>
              )}
              <span>{option}</span>
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <input
      id={inputId}
      type={field.type === "date" ? "date" : "text"}
      value={value}
      disabled={disabled}
      autoFocus
      maxLength={2000}
      placeholder={field.type === "date" ? undefined : "Type your answer here…"}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      className={bigInput}
    />
  );
}
