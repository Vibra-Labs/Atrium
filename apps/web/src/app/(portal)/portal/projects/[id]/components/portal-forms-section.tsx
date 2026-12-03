"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { usePreviewMode } from "@/lib/preview-mode";

type FieldType = "text" | "textarea" | "select" | "date";

interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: string[];
}

interface ProjectForm {
  id: string;
  title: string;
  description: string | null;
  fields: FormField[];
  answers: Record<string, string> | null;
  submittedAt: string | null;
}

const inputClass: string =
  "w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm";

function FieldInput({
  formId,
  field,
  value,
  onChange,
}: {
  formId: string;
  field: FormField;
  value: string;
  onChange: (value: string) => void;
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
      {field.type === "textarea" ? (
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
  onSent: () => void;
  /** Reloads the list after a failed send: the form may have been answered or deleted meanwhile. */
  onRefresh: () => void;
}

function OpenForm({ form, onSent, onRefresh }: OpenFormProps): React.ReactElement {
  const preview: boolean = !!usePreviewMode().preview;
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);

  const send = async (): Promise<void> => {
    setSending(true);
    setError(null);
    try {
      await apiFetch(`/forms/${form.id}/submit`, { method: "POST", body: JSON.stringify({ answers: values }) });
      onSent();
    } catch (err) {
      console.error("Failed to send form answers", err);
      setError(err instanceof Error ? err.message : "Couldn't send your answers. Please try again.");
      onRefresh();
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      {form.fields.map((field: FormField) => (
        <FieldInput
          key={field.id}
          formId={form.id}
          field={field}
          value={values[field.id] ?? ""}
          onChange={(v: string) => setValues((prev: Record<string, string>) => ({ ...prev, [field.id]: v }))}
        />
      ))}
      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
      <button
        onClick={() => void send()}
        disabled={sending || preview}
        className="px-4 py-2 bg-[var(--primary)] text-white rounded-lg text-sm hover:opacity-90 disabled:opacity-50"
      >
        {sending ? "Sending..." : "Send answers"}
      </button>
    </div>
  );
}

/** Forms the team has asked this client to fill in. */
export function PortalFormsSection({ projectId }: { projectId: string }): React.ReactElement {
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
    if (!fresh.some((f: ProjectForm) => f.id === form.id)) {
      setNotice(`"${form.title}" was removed by the team, so there's nothing to send.`);
    }
  };

  const noticeLine: React.ReactElement | null = notice ? (
    <p role="status" className="text-sm text-[var(--muted-foreground)]">
      {notice}
    </p>
  ) : null;

  if (forms === null) return <div className="h-24 bg-[var(--muted)] rounded-lg animate-pulse" />;
  if (forms.length === 0) {
    return (
      <div className="space-y-2">
        {noticeLine}
        <p className="text-sm text-[var(--muted-foreground)]">Nothing to fill in right now.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {noticeLine}
      {forms.map((form: ProjectForm) => (
        <section key={form.id} className="border border-[var(--border)] rounded-xl p-5 space-y-4">
          <div>
            <h3 className="text-base font-semibold">{form.title}</h3>
            {form.description && (
              <p className="text-sm text-[var(--muted-foreground)] mt-1 whitespace-pre-wrap">{form.description}</p>
            )}
          </div>
          {form.submittedAt ? (
            <>
              <p className="flex items-center gap-2 text-sm text-green-600">
                <CheckCircle2 size={16} />
                {justSent === form.id
                  ? "Thanks, your answers were sent"
                  : `Answered on ${new Date(form.submittedAt).toLocaleDateString()}`}
              </p>
              <dl className="space-y-2">
                {form.fields.map((field: FormField) => (
                  <div key={field.id}>
                    <dt className="text-xs text-[var(--muted-foreground)]">{field.label}</dt>
                    <dd className="text-sm whitespace-pre-wrap">{form.answers?.[field.id] ?? "No answer"}</dd>
                  </div>
                ))}
              </dl>
            </>
          ) : (
            <OpenForm
              form={form}
              onSent={() => {
                setJustSent(form.id);
                void load();
              }}
              onRefresh={() => void refreshAfterFailedSend(form)}
            />
          )}
        </section>
      ))}
    </div>
  );
}
