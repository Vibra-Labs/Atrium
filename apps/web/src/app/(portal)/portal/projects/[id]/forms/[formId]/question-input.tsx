"use client";

import { useState } from "react";
import { Paperclip, UploadCloud, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { optionLetter } from "@/lib/guided-form";
import { formUploadPath } from "@/lib/form-uploads";
import type { AnswerFile, FormField } from "@/lib/form-builder";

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
  projectId: string;
  /** The file given as this answer, if any. */
  file: AnswerFile | null;
  onUploaded: (file: AnswerFile) => void;
  onRemoved: () => void;
  onUploading: (uploading: boolean) => void;
}

/** Drop a file, or click to pick one. It's uploaded to the project straight away; the answer is its id. */
function FileDrop({
  inputId,
  projectId,
  file,
  disabled,
  onUploaded,
  onRemoved,
  onUploading,
}: Pick<QuestionInputProps, "inputId" | "projectId" | "file" | "disabled" | "onUploaded" | "onRemoved" | "onUploading">): React.ReactElement {
  const [uploading, setUploading] = useState<boolean>(false);
  const [dragging, setDragging] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (picked: File): Promise<void> => {
    setUploading(true);
    onUploading(true);
    setError(null);
    try {
      const body: FormData = new FormData();
      body.append("file", picked);
      onUploaded(await apiFetch<AnswerFile>(formUploadPath(projectId), { method: "POST", body }));
    } catch (err) {
      console.error("Failed to upload a form file", err);
      setError(err instanceof Error ? err.message : "Couldn't upload the file. Please try again.");
    } finally {
      setUploading(false);
      onUploading(false);
    }
  };

  return (
    <div className="space-y-3">
      <label
        htmlFor={inputId}
        onDragOver={(e: React.DragEvent<HTMLLabelElement>) => {
          e.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e: React.DragEvent<HTMLLabelElement>) => {
          e.preventDefault();
          setDragging(false);
          const dropped: File | undefined = e.dataTransfer.files[0];
          if (dropped && !disabled && !uploading) void upload(dropped);
        }}
        className={`flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed px-6 py-10 text-center transition-colors ${
          disabled ? "opacity-60" : "cursor-pointer hover:border-[var(--primary)]"
        } ${dragging ? "border-[var(--primary)] bg-[var(--primary)]/5" : "border-[var(--border)]"}`}
      >
        <UploadCloud size={28} className="text-[var(--primary)]" />
        <span className="text-base">
          {uploading ? "Uploading…" : file ? "Drop another file to replace it" : "Drop a file here, or click to choose"}
        </span>
        <input
          id={inputId}
          type="file"
          className="sr-only"
          disabled={disabled || uploading}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            const picked: File | undefined = e.target.files?.[0];
            if (picked) void upload(picked);
            e.target.value = "";
          }}
        />
      </label>
      {file && (
        <p className="flex items-center gap-2 text-base">
          <Paperclip size={16} />
          <span className="truncate">{file.filename}</span>
          {!disabled && (
            <button
              type="button"
              onClick={onRemoved}
              aria-label={`Remove ${file.filename}`}
              className="p-1 rounded text-[var(--muted-foreground)] hover:text-red-500"
            >
              <X size={16} />
            </button>
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
    </div>
  );
}

/** The answer box for one question: text, paragraph, choice, date or file. */
export function QuestionInput({
  field,
  inputId,
  labelId,
  value,
  disabled,
  onChange,
  onPicked,
  projectId,
  file,
  onUploaded,
  onRemoved,
  onUploading,
}: QuestionInputProps): React.ReactElement {
  if (field.type === "file") {
    return (
      <FileDrop
        inputId={inputId}
        projectId={projectId}
        file={file}
        disabled={disabled}
        onUploaded={onUploaded}
        onRemoved={onRemoved}
        onUploading={onUploading}
      />
    );
  }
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
              data-option={option}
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
