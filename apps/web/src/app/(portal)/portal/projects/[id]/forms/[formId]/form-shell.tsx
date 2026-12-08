"use client";

import Link from "next/link";
import { X } from "lucide-react";
import { usePortalBrand, type PortalBrand } from "@/lib/portal-brand";
import styles from "./guided-form.module.css";

interface FormShellProps {
  title: string;
  projectId: string;
  /** 0 to 1; no bar when left out. */
  progress?: number;
  /** The agency-colour wash behind the welcome and thank-you screens. */
  wash?: boolean;
  /** Read out by screen readers when it changes, e.g. "Question 2 of 8". */
  announce?: string;
  children: React.ReactNode;
}

/** The full-screen frame of a guided form: the agency's logo and name, a progress bar, and a way out. */
export function FormShell({
  title,
  projectId,
  progress,
  wash = false,
  announce = "",
  children,
}: FormShellProps): React.ReactElement {
  const brand: PortalBrand = usePortalBrand();
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className={`fixed inset-0 z-50 overflow-y-auto text-[var(--foreground)] ${wash ? styles.wash : "bg-[var(--background)]"}`}
    >
      <header className="flex items-center gap-3 px-5 sm:px-8 py-4">
        {!brand.hideLogo && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={brand.logoSrc || "/icon-64.png"} alt="" className="h-8 w-8 object-contain shrink-0" />
        )}
        <span className="font-semibold truncate flex-1 min-w-0">{brand.orgName}</span>
        <Link
          href={`/portal/projects/${projectId}`}
          aria-label="Close"
          className="p-2 rounded-lg text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--muted)]"
        >
          <X size={20} />
        </Link>
      </header>
      {progress !== undefined && (
        <div className="h-1 mx-5 sm:mx-8 rounded-full bg-[var(--muted)] overflow-hidden">
          <div
            className={`${styles.bar} h-full rounded-full bg-[var(--primary)]`}
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
      )}
      {/* One region for the whole flow: screen readers announce changes, not regions that appear. */}
      <p aria-live="polite" className="sr-only">
        {announce}
      </p>
      <main className="max-w-2xl mx-auto px-5 sm:px-8 pt-[10vh] pb-16">{children}</main>
    </div>
  );
}

/** A full-screen message in place of the form (closed, removed, failed), with a way back. */
export function FormMessage({ projectId, message }: { projectId: string; message: string }): React.ReactElement {
  return (
    <FormShell title="Form" projectId={projectId} wash>
      <div className="space-y-6">
        <h1 className="font-serif text-3xl sm:text-4xl">{message}</h1>
        <Link
          href={`/portal/projects/${projectId}`}
          className="inline-block px-6 py-3 rounded-xl border border-[var(--border)] font-semibold hover:bg-[var(--muted)]"
        >
          Back to the project
        </Link>
      </div>
    </FormShell>
  );
}
