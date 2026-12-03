export type FieldType = "text" | "textarea" | "select" | "date" | "file";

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
  file: "File upload",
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

/** A file a client answered a file question with. */
export interface AnswerFile {
  id: string;
  filename: string;
}

/** Answers as the forms list returns them: when they came in, last changed, and how many versions were saved. */
export interface AnswerTimes {
  submittedAt: string;
  updatedAt: string;
  revisionCount: number;
}

/** Whether the client changed answers after first sending them: each change saves another version. */
export function wasEdited(form: Pick<AnswerTimes, "revisionCount">): boolean {
  return form.revisionCount > 1;
}

/** "Answered Dec 1", plus when the client last changed the answers. */
export function answeredLabel(form: AnswerTimes): string {
  const answered: string = `Answered ${new Date(form.submittedAt).toLocaleDateString()}`;
  return wasEdited(form) ? `${answered} · updated ${new Date(form.updatedAt).toLocaleDateString()}` : answered;
}

/** One set of answers a client sent, from GET /forms/:id/revisions. */
export interface FormRevision {
  id: string;
  answers: Record<string, string>;
  savedAt: string;
  /** Null once the person's account is gone. */
  savedBy: { id: string; name: string } | null;
}

export interface AnswerChange {
  field: FormField;
  before: string | undefined;
  after: string | undefined;
}

/** One edit: the answers saved and which of them differ from the version before. */
export interface RevisionEdit {
  revision: FormRevision;
  changes: AnswerChange[];
}

/** What each edit changed, newest first. The first answers aren't an edit, so they're left out. */
export function revisionChanges(fields: FormField[], revisions: FormRevision[]): RevisionEdit[] {
  return revisions
    .slice(1)
    .map((revision: FormRevision, i: number) => {
      const before: Record<string, string> = revisions[i].answers;
      const changes: AnswerChange[] = fields
        .filter((f: FormField) => (before[f.id] ?? "") !== (revision.answers[f.id] ?? ""))
        .map((f: FormField) => ({ field: f, before: before[f.id], after: revision.answers[f.id] }));
      return { revision, changes };
    })
    .reverse();
}
