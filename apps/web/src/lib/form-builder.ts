export type FieldType = "text" | "textarea" | "select" | "date";

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

/** What a project form and a workspace template have in common. */
export interface FormContent {
  title: string;
  description: string | null;
  fields: FormField[];
}

/** A question as it's being edited: choice options are one per line. */
export interface DraftQuestion {
  label: string;
  type: FieldType;
  required: boolean;
  options: string;
}

export interface FormDraft {
  title: string;
  description: string;
  questions: DraftQuestion[];
}

export type FieldPayload = Omit<FormField, "id">;

/** The body for POST /forms (plus projectId) and POST/PUT /form-templates. */
export interface FormPayload {
  title: string;
  description?: string;
  fields: FieldPayload[];
}

export const TYPE_LABELS: Record<FieldType, string> = {
  text: "Short answer",
  textarea: "Paragraph",
  select: "Choice",
  date: "Date",
};

export const MAX_QUESTIONS: number = 50;

export const EMPTY_QUESTION: DraftQuestion = { label: "", type: "text", required: false, options: "" };

export function toDraft(content: FormContent): FormDraft {
  return {
    title: content.title,
    description: content.description ?? "",
    questions: content.fields.map((f: FormField) => ({
      label: f.label,
      type: f.type,
      required: f.required,
      options: (f.options ?? []).join("\n"),
    })),
  };
}

export function toPayload(title: string, description: string, questions: DraftQuestion[]): FormPayload {
  return {
    title,
    ...(description ? { description } : {}),
    fields: questions.map((q: DraftQuestion) => ({
      label: q.label,
      type: q.type,
      required: q.required,
      ...(q.type === "select" ? { options: q.options.split("\n").map((o: string) => o.trim()).filter(Boolean) } : {}),
    })),
  };
}

export function canSave(title: string, questions: DraftQuestion[]): boolean {
  return (
    title.trim() !== "" &&
    questions.every((q: DraftQuestion) => q.label.trim() !== "" && (q.type !== "select" || q.options.trim() !== ""))
  );
}
