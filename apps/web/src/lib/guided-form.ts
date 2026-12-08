import type { AnswerFile, FieldType, FormField } from "./form-builder";

/** A project form as a client sees it (GET /forms/mine/:projectId). */
export interface PortalForm {
  id: string;
  title: string;
  description: string | null;
  fields: FormField[];
  answers: Record<string, string> | null;
  submittedAt: string | null;
  updatedAt: string;
  revisionCount: number;
  files: AnswerFile[];
}

/** Where the client is in the guided form. */
export type Step =
  | { kind: "welcome" }
  | { kind: "question"; index: number }
  | { kind: "review" }
  | { kind: "thanks" };

const SECONDS_PER_QUESTION: number = 40;

/** "About N min" on the welcome screen: 40 seconds a question, rounded up, at least a minute. */
export function estimateMinutes(questionCount: number): number {
  return Math.max(1, Math.ceil((questionCount * SECONDS_PER_QUESTION) / 60));
}

/** The saved answers to start an edit from, leaving out files that were removed since. */
export function startingAnswers(form: PortalForm): Record<string, string> {
  const answers: Record<string, string> = { ...(form.answers ?? {}) };
  for (const field of form.fields) {
    const id: string | undefined = answers[field.id];
    if (field.type === "file" && id && !form.files.some((f: AnswerFile) => f.id === id)) delete answers[field.id];
  }
  return answers;
}

export function missingRequired(field: FormField, value: string | undefined): boolean {
  return field.required && !value?.trim();
}

const LETTERS: string = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The key that picks a choice option: A to Z, then none. */
export function optionLetter(index: number): string | null {
  return LETTERS[index] ?? null;
}

/** The choice option a key press picks, if any. */
export function optionForKey(field: FormField, key: string): string | null {
  if (field.type !== "select" || key.length !== 1) return null;
  const index: number = LETTERS.indexOf(key.toUpperCase());
  return index === -1 ? null : (field.options?.[index] ?? null);
}

interface KeyPress {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

/**
 * What a key press on a question does. In a paragraph Enter adds a line. The up arrow goes back
 * only where the input doesn't use it: not in a paragraph (caret), a date (its parts) or a choice (options).
 */
export function continueKey(fieldType: FieldType, e: KeyPress): "continue" | "back" | null {
  if (e.key === "Enter") {
    // In a paragraph, Enter and Shift+Enter both add a line.
    if (fieldType === "textarea") return e.metaKey || e.ctrlKey ? "continue" : null;
    if (e.shiftKey) return "back";
    return "continue";
  }
  if (e.key === "ArrowUp" && (fieldType === "text" || fieldType === "file")) return "back";
  return null;
}

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? "";
}

/** A form in progress, kept for the tab so a refresh picks up where the client was. */
export interface FormDraft {
  answers: Record<string, string>;
  step: Step;
  /** Files uploaded while filling it in, not yet sent. */
  uploads: string[];
  /** Names of files picked as answers, for showing them again. */
  picked: AnswerFile[];
  /** The form's updatedAt when the client started, so a resumed draft can't silently overwrite newer answers. */
  basedOn: string;
}

function draftKey(formId: string): string {
  return `atrium:form-draft:${formId}`;
}

export function loadDraft(storage: Pick<Storage, "getItem">, formId: string): FormDraft | null {
  const raw: string | null = storage.getItem(draftKey(formId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as FormDraft;
  } catch (err) {
    console.error("Ignoring a form draft that couldn't be read", err);
    return null;
  }
}

export function saveDraft(storage: Pick<Storage, "setItem">, formId: string, draft: FormDraft): void {
  storage.setItem(draftKey(formId), JSON.stringify(draft));
}

export function clearDraft(storage: Pick<Storage, "removeItem">, formId: string): void {
  storage.removeItem(draftKey(formId));
}
