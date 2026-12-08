import { BadRequestException } from "@nestjs/common";

export const FIELD_TYPES = ["text", "textarea", "select", "date", "file"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

/** A question as the team sends it, before it's checked and numbered. */
export type FormFieldInput = Omit<FormField, "id">;

/** A form or template title, trimmed. One that's only spaces would show as a blank heading. */
export function formTitle(title: string): string {
  const trimmed: string = title.trim();
  if (!trimmed) throw new BadRequestException("The form needs a title");
  return trimmed;
}

/** Checks the team's questions and numbers them f1..fn. Choice options are trimmed and de-duplicated. */
export function normalizeFields(fields: FormFieldInput[]): FormField[] {
  return fields.map((f: FormFieldInput, i: number) => {
    const label: string = f.label.trim();
    if (!label) throw new BadRequestException("Every question needs a label");
    const field: FormField = { id: `f${i + 1}`, label, type: f.type, required: f.required };
    if (f.type === "select") {
      // Blank and repeated options would show as empty or ambiguous choices.
      const options: string[] = [...new Set((f.options ?? []).map((o: string) => o.trim()).filter(Boolean))];
      if (options.length === 0) throw new BadRequestException(`"${label}" needs at least one option`);
      field.options = options;
    }
    return field;
  });
}

// A file answer is the id of a file the client uploaded to the project.
const MAX_LENGTH: Record<FieldType, number> = { text: 2000, textarea: 10000, select: 200, date: 10, file: 100 };
const ISO_DATE: RegExp = /^\d{4}-\d{2}-\d{2}$/;

/** YYYY-MM-DD that names a day that exists (Date.parse would roll Feb 31 over into March). */
function isRealDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed: Date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Checks a client's answers against the form's questions and returns them trimmed, empties dropped. */
export function validateAnswers(fields: FormField[], answers: Record<string, unknown>): Record<string, string> {
  const byId: Map<string, FormField> = new Map(fields.map((f: FormField) => [f.id, f]));
  for (const key of Object.keys(answers)) {
    if (!byId.has(key)) throw new BadRequestException("Unknown question in answers");
  }

  const cleaned: Record<string, string> = {};
  for (const field of fields) {
    const raw: unknown = answers[field.id];
    if (raw !== undefined && raw !== null && typeof raw !== "string") {
      throw new BadRequestException(`"${field.label}" must be text`);
    }
    const value: string = (raw ?? "").trim();
    if (!value) {
      if (field.required) throw new BadRequestException(`"${field.label}" is required`);
      continue;
    }
    if (value.length > MAX_LENGTH[field.type]) throw new BadRequestException(`"${field.label}" is too long`);
    if (field.type === "select" && !(field.options ?? []).includes(value)) {
      throw new BadRequestException(`"${field.label}" must be one of the options`);
    }
    if (field.type === "date" && !isRealDate(value)) {
      throw new BadRequestException(`"${field.label}" must be a date`);
    }
    cleaned[field.id] = value;
  }
  return cleaned;
}

/** The file ids given as answers to file questions. */
export function fileAnswerIds(fields: FormField[], answers: Record<string, string>): string[] {
  return fields.filter((f: FormField) => f.type === "file" && answers[f.id]).map((f: FormField) => answers[f.id]);
}

/** The labels of questions whose answer differs between two answer sets, in form order. */
export function changedQuestions(
  fields: FormField[],
  before: Record<string, string>,
  after: Record<string, string>,
): string[] {
  return fields.filter((f: FormField) => (before[f.id] ?? "") !== (after[f.id] ?? "")).map((f: FormField) => f.label);
}
