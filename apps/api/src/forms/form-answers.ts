import { BadRequestException } from "@nestjs/common";

export const FIELD_TYPES = ["text", "textarea", "select", "date"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

const MAX_LENGTH: Record<FieldType, number> = { text: 2000, textarea: 10000, select: 200, date: 10 };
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
