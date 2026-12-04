"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ChevronDown, ChevronRight } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { usePreviewMode } from "@/lib/preview-mode";
import { FormAnswer } from "@/components/form-answer";
import { answeredLabel, type FormField } from "@/lib/form-builder";
import { estimateMinutes, type PortalForm } from "@/lib/guided-form";

function formPath(projectId: string, formId: string): string {
  return `/portal/projects/${projectId}/forms/${formId}`;
}

/** A form waiting on the client: shown first so it isn't missed, and opened full screen. */
function WaitingForm({ form, projectId }: { form: PortalForm; projectId: string }): React.ReactElement {
  const count: number = form.fields.length;
  return (
    <section
      aria-label={form.title}
      className="p-5 sm:p-6 rounded-2xl bg-[var(--background)] border-2 border-[var(--primary)] flex flex-col sm:flex-row sm:items-center gap-4"
    >
      <div className="flex-1 min-w-0 space-y-1">
        <span className="inline-flex px-2.5 py-0.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] text-xs font-semibold">
          Waiting on you
        </span>
        <h3 className="font-serif text-xl">{form.title}</h3>
        {form.description && (
          <p className="text-sm text-[var(--muted-foreground)] line-clamp-2">{form.description}</p>
        )}
        <p className="text-xs text-[var(--muted-foreground)]">
          {count} {count === 1 ? "question" : "questions"} · about {estimateMinutes(count)} min
        </p>
      </div>
      <Link
        href={formPath(projectId, form.id)}
        className="self-start sm:self-auto px-5 py-2.5 bg-[var(--primary)] text-white rounded-xl text-sm font-semibold hover:opacity-90"
      >
        Start <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}

/** A form the client already answered: one line, opened to see what they sent and change it. */
function AnsweredForm({ form, projectId }: { form: PortalForm; projectId: string }): React.ReactElement {
  const preview: boolean = !!usePreviewMode().preview;
  const [open, setOpen] = useState<boolean>(false);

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
          {answeredLabel({ submittedAt: form.submittedAt ?? "", updatedAt: form.updatedAt, revisionCount: form.revisionCount })}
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
            <Link href={`${formPath(projectId, form.id)}?edit=1`} className="inline-block text-sm text-[var(--primary)] hover:underline">
              Edit answers
            </Link>
          )}
        </dl>
      )}
    </div>
  );
}

/** Forms the team asked this client to fill in. Renders nothing when there are none. */
export function PortalFormsSection({ projectId }: { projectId: string }): React.ReactElement | null {
  const [forms, setForms] = useState<PortalForm[] | null>(null);

  useEffect(() => {
    apiFetch<PortalForm[]>(`/forms/mine/${projectId}`)
      .then(setForms)
      .catch((err: unknown) => {
        console.error("Failed to load forms", err);
        setForms([]);
      });
  }, [projectId]);

  if (!forms || forms.length === 0) return null;

  return (
    <div id="forms" className="space-y-3">
      {forms
        .filter((f: PortalForm) => !f.submittedAt)
        .map((form: PortalForm) => (
          <WaitingForm key={form.id} form={form} projectId={projectId} />
        ))}
      {forms
        .filter((f: PortalForm) => f.submittedAt)
        .map((form: PortalForm) => (
          <AnsweredForm key={form.id} form={form} projectId={projectId} />
        ))}
    </div>
  );
}
