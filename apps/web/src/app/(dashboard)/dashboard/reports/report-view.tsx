"use client";

import { useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { Download } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useIsOwner } from "@/components/owner-only";
import { downloadCsv } from "@/lib/download";

interface ReportViewProps<T> {
  title: string;
  description: string;
  path: string;
  children: (report: T) => ReactNode;
}

/** Loads the report at `path` and shows it under its title, with a CSV export of the same report. */
export function ReportView<T>({ title, description, path, children }: ReportViewProps<T>): ReactElement {
  const isOwner: boolean = useIsOwner();
  const [report, setReport] = useState<T | null>(null);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    apiFetch<T>(path)
      .then(setReport)
      .catch((err: unknown) => {
        console.error(err);
        setError("Couldn't load this report. Reload the page to try again.");
      });
  }, [path]);

  function exportCsv(): void {
    setError("");
    downloadCsv(`${path}/export`).catch((err: unknown) => {
      console.error(err);
      setError("Couldn't export this report. Try again in a minute.");
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">{description}</p>
        </div>
        {isOwner && (
          <button
            onClick={exportCsv}
            className="flex shrink-0 items-center gap-1.5 px-3 py-2 border border-[var(--border)] rounded-lg text-sm"
          >
            <Download size={16} /> Export CSV
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {report !== null ? children(report) : !error && (
        <div className="text-sm text-[var(--muted-foreground)]">Loading…</div>
      )}
    </div>
  );
}

export function ReportTable({ label, headers, rows }: { label: string; headers: string[]; rows: ReactNode[][] }): ReactElement {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full border border-[var(--border)] rounded-lg text-sm">
        <thead>
          <tr className="text-left text-xs text-[var(--muted-foreground)]">
            {headers.map((h) => <th key={h} className="p-2">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i} className="border-t border-[var(--border)]">
              {cells.map((cell, j) => <td key={headers[j]} className="p-2">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
