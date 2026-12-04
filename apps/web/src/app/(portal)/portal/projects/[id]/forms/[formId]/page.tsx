"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import { usePortalBrand } from "@/lib/portal-brand";
import type { PortalForm } from "@/lib/guided-form";
import { FormShell } from "./form-shell";
import { GuidedForm } from "./guided-form";

type Loaded =
  | { kind: "loading" }
  | { kind: "ready"; form: PortalForm }
  | { kind: "closed" }
  | { kind: "removed" }
  | { kind: "failed" };

/** A form a client fills in, full screen, one question at a time. */
export default function FormPage(): React.ReactElement {
  const { id: projectId, formId } = useParams<{ id: string; formId: string }>();
  const editing: boolean = useSearchParams().get("edit") === "1";
  const { orgName } = usePortalBrand();
  const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });

  useEffect(() => {
    let cancelled: boolean = false;
    const load = async (): Promise<Loaded> => {
      try {
        // The project page refuses archived projects; the form follows it.
        await apiFetch(`/projects/mine/${projectId}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) return { kind: "closed" };
        throw err;
      }
      const forms: PortalForm[] = await apiFetch<PortalForm[]>(`/forms/mine/${projectId}`);
      const form: PortalForm | undefined = forms.find((f: PortalForm) => f.id === formId);
      return form ? { kind: "ready", form } : { kind: "removed" };
    };
    load()
      .then((result: Loaded) => {
        if (!cancelled) setLoaded(result);
      })
      .catch((err: unknown) => {
        console.error("Failed to load the form", err);
        if (!cancelled) setLoaded({ kind: "failed" });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, formId]);

  if (loaded.kind === "ready") return <GuidedForm form={loaded.form} projectId={projectId} editing={editing} />;

  const message: string | null =
    loaded.kind === "closed"
      ? "This project is closed"
      : loaded.kind === "removed"
        ? `This form was removed by ${orgName}`
        : loaded.kind === "failed"
          ? "Couldn't load this form. Please try again."
          : null;
  return (
    <FormShell title="Form" projectId={projectId} wash>
      {message && (
        <div className="space-y-6">
          <h1 className="font-serif text-3xl sm:text-4xl">{message}</h1>
          <Link
            href={`/portal/projects/${projectId}`}
            className="inline-block px-6 py-3 rounded-xl border border-[var(--border)] font-semibold hover:bg-[var(--muted)]"
          >
            Back to the project
          </Link>
        </div>
      )}
    </FormShell>
  );
}
