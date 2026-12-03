"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, Paperclip, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { usePreviewMode } from "@/lib/preview-mode";
import { FormAnswer } from "@/components/form-answer";
import { answeredLabel, type AnswerFile, type FormField } from "@/lib/form-builder";

interface ProjectForm {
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

const inputClass: string =
  "w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm";

interface FileInputProps {
  id: string;
  projectId: string;
  /** The file currently given as the answer, if any. */
  file: AnswerFile | null;
  required: boolean;
  disabled: boolean;
  onPicked: (file: AnswerFile) => void;
  onRemoved: () => void;
  onUploading: (uploading: boolean) => void;
}

/** Uploads the picked file to the project straight away; the answer is the new file's id. */
function FileInput({
  id,
  projectId,
  file,
  required,
  disabled,
  onPicked,
  onRemoved,
  onUploading,
}: FileInputProps): React.ReactElement {
  const [uploading, setUploading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (picked: File): Promise<void> => {
    setUploading(true);
    onUploading(true);
    setError(null);
    try {
      const body: FormData = new FormData();
      body.append("file", picked);
      const saved: AnswerFile = await apiFetch<AnswerFile>(`/files/upload/mine?projectId=${projectId}&forForm=true`, {
        method: "POST",
        body,
      });
      onPicked(saved);
    } catch (err) {
      console.error("Failed to upload a form file", err);
      setError(err instanceof Error ? err.message : "Couldn't upload the file. Please try again.");
    } finally {
      setUploading(false);
      onUploading(false);
    }
  };

  return (
    <div className="mt-1 space-y-1">
      {file && (
        <p className="flex items-center gap-1.5 text-sm">
          <Paperclip size={14} />
          {file.filename}
          {!disabled && (
            <button
              type="button"
              onClick={onRemoved}
              aria-label={`Remove ${file.filename}`}
              className="ml-1 text-[var(--muted-foreground)] hover:text-red-500"
            >
              <X size={14} />
            </button>
          )}
        </p>
      )}
      <input
        id={id}
        type="file"
        required={required && !file}
        disabled={disabled || uploading}
        onChange={(e) => {
          const picked: File | undefined = e.target.files?.[0];
          if (picked) void upload(picked);
          e.target.value = "";
        }}
        className="block text-sm file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border file:border-[var(--border)] file:bg-[var(--background)] file:text-sm"
      />
      {uploading && <p className="text-xs text-[var(--muted-foreground)]">Uploading...</p>}
      {error && <p className="text-xs text-red-500">{error}</p>}
    </div>
  );
}

/** Deletes an upload the client didn't keep as an answer, so it doesn't linger in the project's files. */
function discardUpload(fileId: string): void {
  apiFetch(`/forms/uploads/${fileId}`, { method: "DELETE" }).catch((err: unknown) =>
    console.error("Failed to discard an unused form upload", err),
  );
}

function FieldInput({
  formId,
  projectId,
  field,
  value,
  file,
  disabled,
  onChange,
  onFilePicked,
  onUploading,
}: {
  formId: string;
  projectId: string;
  field: FormField;
  value: string;
  file: AnswerFile | null;
  disabled: boolean;
  onChange: (value: string) => void;
  /** A new upload for a file question, or null when the client removed it. */
  onFilePicked: (file: AnswerFile | null) => void;
  onUploading: (uploading: boolean) => void;
}): React.ReactElement {
  const id: string = `form-${formId}-${field.id}`;
  const common: { id: string; value: string; required: boolean; className: string } = {
    id,
    value,
    required: field.required,
    className: inputClass,
  };
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">
        {field.label}
        {field.required && <span className="text-red-500"> *</span>}
      </label>
      {field.type === "file" ? (
        <FileInput
          id={id}
          projectId={projectId}
          file={file}
          required={field.required}
          disabled={disabled}
          onPicked={onFilePicked}
          onRemoved={() => onFilePicked(null)}
          onUploading={onUploading}
        />
      ) : field.type === "textarea" ? (
        <textarea {...common} rows={4} maxLength={10000} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === "select" ? (
        <select {...common} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose one</option>
          {(field.options ?? []).map((o: string) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...common}
          type={field.type === "date" ? "date" : "text"}
          maxLength={2000}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

interface OpenFormProps {
  form: ProjectForm;
  projectId: string;
  /** Set when changing answers already sent: starts from them and can be cancelled. */
  onCancel?: () => void;
  onSent: () => void;
  /** Reloads the list after a failed send: the form may have been answered or deleted meanwhile. */
  onRefresh: () => void;
}

/** The saved answers to start an edit from, leaving out files that were removed since. */
function startingAnswers(form: ProjectForm): Record<string, string> {
  const answers: Record<string, string> = { ...(form.answers ?? {}) };
  for (const field of form.fields) {
    const id: string | undefined = answers[field.id];
    if (field.type === "file" && id && !form.files.some((f: AnswerFile) => f.id === id)) delete answers[field.id];
  }
  return answers;
}

/** A form waiting on the client (shown first so it isn't missed), or one they're changing. */
function OpenForm({ form, projectId, onCancel, onSent, onRefresh }: OpenFormProps): React.ReactElement {
  const preview: boolean = !!usePreviewMode().preview;
  const editing: boolean = !!onCancel;
  const [values, setValues] = useState<Record<string, string>>(() => startingAnswers(form));
  const [picked, setPicked] = useState<AnswerFile[]>(form.files);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [uploads, setUploads] = useState<number>(0);
  // Files uploaded while this form is open. Any not sent as an answer are discarded.
  const sessionUploads: React.MutableRefObject<Set<string>> = useRef<Set<string>>(new Set());
  const sent: React.MutableRefObject<boolean> = useRef<boolean>(false);
  // While answers are on their way the uploads may be saved with them, so they're not discarded yet.
  const inFlight: React.MutableRefObject<boolean> = useRef<boolean>(false);
  const unmounted: React.MutableRefObject<boolean> = useRef<boolean>(false);

  const discardUnsent = (keep: string[] = []): void => {
    for (const id of sessionUploads.current) if (!keep.includes(id)) discardUpload(id);
    sessionUploads.current = new Set();
  };

  // Leaving without sending (another page, closing the edit) discards what was uploaded meanwhile.
  // Leaving mid-send leaves that to the send, once it knows whether the answers were saved.
  useEffect(() => () => {
    unmounted.current = true;
    if (!sent.current && !inFlight.current) discardUnsent();
  }, []);

  const pickFile = (field: FormField, file: AnswerFile | null): void => {
    const previous: string | undefined = values[field.id];
    if (previous && sessionUploads.current.has(previous)) {
      sessionUploads.current.delete(previous);
      discardUpload(previous);
    }
    if (file) {
      sessionUploads.current.add(file.id);
      setPicked((prev: AnswerFile[]) => [...prev, file]);
    }
    setValues((prev: Record<string, string>) => ({ ...prev, [field.id]: file?.id ?? "" }));
  };

  const send = async (): Promise<void> => {
    setSending(true);
    setError(null);
    inFlight.current = true;
    try {
      await apiFetch(`/forms/${form.id}/submit`, {
        method: "POST",
        body: JSON.stringify({ answers: values, basedOn: form.updatedAt }),
      });
      sent.current = true;
      discardUnsent(Object.values(values));
      onSent();
    } catch (err) {
      console.error("Failed to send form answers", err);
      if (unmounted.current) discardUnsent();
      setError(err instanceof Error ? err.message : "Couldn't send your answers. Please try again.");
      onRefresh();
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <section
      aria-label={form.title}
      className="p-5 sm:p-6 rounded-2xl bg-[var(--background)] border-2 border-[var(--primary)]"
    >
      {/* A real form, so the browser checks required questions before anything is sent. */}
      <form
        className="space-y-4"
        onSubmit={(e: React.FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="space-y-1">
          <span className="inline-flex px-2.5 py-0.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] text-xs font-semibold">
            {editing ? "Changing your answers" : "Waiting on you"}
          </span>
          <h3 className="text-base font-bold">{form.title}</h3>
          {form.description && (
            <p className="text-sm text-[var(--muted-foreground)] whitespace-pre-wrap">{form.description}</p>
          )}
        </div>
        {form.fields.map((field: FormField) => (
          <FieldInput
            key={field.id}
            formId={form.id}
            projectId={projectId}
            field={field}
            value={values[field.id] ?? ""}
            file={picked.find((f: AnswerFile) => f.id === values[field.id]) ?? null}
            disabled={preview}
            onChange={(v: string) => setValues((prev: Record<string, string>) => ({ ...prev, [field.id]: v }))}
            onFilePicked={(file: AnswerFile | null) => pickFile(field, file)}
            onUploading={(on: boolean) => setUploads((n: number) => n + (on ? 1 : -1))}
          />
        ))}
        {error && (
          <p role="alert" className="text-sm text-red-500">
            {error}
          </p>
        )}
        <div className="flex items-center gap-2">
          <button
            type="submit"
            disabled={sending || uploads > 0 || preview}
            className="px-4 py-2 bg-[var(--primary)] text-white rounded-lg text-sm font-semibold hover:opacity-90 disabled:opacity-50"
          >
            {sending ? "Sending..." : editing ? "Save changes" : "Send answers"}
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={() => {
                discardUnsent();
                onCancel();
              }}
              disabled={sending}
              className="px-4 py-2 border border-[var(--border)] rounded-lg text-sm hover:bg-[var(--muted)]"
            >
              Cancel
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

/** A form the client already answered: one line, opened to see what they sent and change it. */
function AnsweredForm({
  form,
  projectId,
  justSent,
  onSent,
  onRefresh,
}: {
  form: ProjectForm;
  projectId: string;
  justSent: boolean;
  onSent: () => void;
  onRefresh: () => void;
}): React.ReactElement {
  const preview: boolean = !!usePreviewMode().preview;
  const [open, setOpen] = useState<boolean>(justSent);
  const [editing, setEditing] = useState<boolean>(false);

  // New answers were saved (by this client or another): an open edit would start from stale ones.
  useEffect(() => {
    setEditing(false);
  }, [form.updatedAt]);

  if (editing) {
    return (
      <OpenForm
        form={form}
        projectId={projectId}
        onCancel={() => setEditing(false)}
        onSent={() => {
          setEditing(false);
          setOpen(true);
          onSent();
        }}
        onRefresh={onRefresh}
      />
    );
  }

  return (
    <div className="border border-[var(--border)] rounded-xl">
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full flex items-center gap-2 p-3 text-left"
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span className="text-sm font-medium truncate">{form.title}</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-green-600 shrink-0">
          <CheckCircle2 size={14} />
          {justSent ? "Thanks, your answers were sent" : answeredLabel({ submittedAt: form.submittedAt ?? "", updatedAt: form.updatedAt, revisionCount: form.revisionCount })}
        </span>
      </button>
      {open && (
        <dl className="px-9 pb-3 space-y-2">
          {form.fields.map((field: FormField) => (
            <div key={field.id}>
              <dt className="text-xs text-[var(--muted-foreground)]">{field.label}</dt>
              <FormAnswer field={field} value={form.answers?.[field.id]} files={form.files} emptyText="No answer" />
            </div>
          ))}
          {!preview && (
            <button onClick={() => setEditing(true)} className="text-sm text-[var(--primary)] hover:underline">
              Edit answers
            </button>
          )}
        </dl>
      )}
    </div>
  );
}

/** Forms the team asked this client to fill in. Renders nothing when there are none. */
export function PortalFormsSection({
  projectId,
  onSent,
}: {
  projectId: string;
  /** Called after answers are sent: uploaded files now belong to the project's files too. */
  onSent?: () => void;
}): React.ReactElement | null {
  const [forms, setForms] = useState<ProjectForm[] | null>(null);
  const [justSent, setJustSent] = useState<string | null>(null);
  // Shown when a form the client was filling in was removed by the team meanwhile.
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (): Promise<ProjectForm[]> => {
    try {
      const fresh: ProjectForm[] = await apiFetch<ProjectForm[]>(`/forms/mine/${projectId}`);
      setForms(fresh);
      return fresh;
    } catch (err) {
      console.error("Failed to load forms", err);
      setForms([]);
      return [];
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshAfterFailedSend = async (form: ProjectForm): Promise<void> => {
    const fresh: ProjectForm[] = await load();
    const now: ProjectForm | undefined = fresh.find((f: ProjectForm) => f.id === form.id);
    if (!now) {
      setNotice(`"${form.title}" was removed by the team, so there's nothing to send.`);
    } else if (now.updatedAt !== form.updatedAt) {
      setNotice(`Someone else on your project just answered "${form.title}". Check their answers, and edit them if needed.`);
    }
  };

  if (!forms || (forms.length === 0 && !notice)) return null;

  const handleSent = (form: ProjectForm): void => {
    setJustSent(form.id);
    void load();
    onSent?.();
  };

  const open: ProjectForm[] = forms.filter((f: ProjectForm) => !f.submittedAt);
  const answered: ProjectForm[] = forms.filter((f: ProjectForm) => f.submittedAt);

  return (
    <div id="forms" className="space-y-3">
      {notice && (
        <p role="status" className="text-sm text-[var(--muted-foreground)]">
          {notice}
        </p>
      )}
      {open.map((form: ProjectForm) => (
        <OpenForm
          key={form.id}
          form={form}
          projectId={projectId}
          onSent={() => handleSent(form)}
          onRefresh={() => void refreshAfterFailedSend(form)}
        />
      ))}
      {answered.map((form: ProjectForm) => (
        <AnsweredForm
          key={form.id}
          form={form}
          projectId={projectId}
          justSent={justSent === form.id}
          onSent={() => handleSent(form)}
          onRefresh={() => void refreshAfterFailedSend(form)}
        />
      ))}
    </div>
  );
}
