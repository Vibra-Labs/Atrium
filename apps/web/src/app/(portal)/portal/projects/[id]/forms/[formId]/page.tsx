"use client";

import { useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import { usePortalBrand } from "@/lib/portal-brand";
import type { PortalForm } from "@/lib/guided-form";
import { FormMessage, FormShell } from "./form-shell";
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
  if (message) return <FormMessage projectId={projectId} message={message} />;
  return <FormShell title="Form" projectId={projectId} wash>{null}</FormShell>;
}
