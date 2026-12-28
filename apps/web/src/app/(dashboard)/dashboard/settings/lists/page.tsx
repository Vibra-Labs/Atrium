"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { listClass } from "@/components/settings-ui";
import { apiFetch } from "@/lib/api";
import { PROJECT_STATUSES_PATH } from "@/lib/project-status";
import { PIPELINES_PATH } from "@/lib/pursuit";
import { PageHeading } from "../page-heading";
import { LISTS_PATH } from "../settings-menu";

interface ListRow {
  slug: string;
  title: string;
  hint: string;
  /** Endpoint that returns the whole list. */
  path: string;
  singular: string;
  plural: string;
}

const ROWS: ListRow[] = [
  { slug: "statuses", title: "Project statuses", hint: "The stages a signed project moves through", path: PROJECT_STATUSES_PATH, singular: "status", plural: "statuses" },
  { slug: "labels", title: "Labels", hint: "Group projects, tasks, files and contacts", path: "/labels", singular: "label", plural: "labels" },
  { slug: "pipelines", title: "Pipelines", hint: "The steps before a contract is won or lost", path: PIPELINES_PATH, singular: "pipeline", plural: "pipelines" },
  { slug: "sources", title: "Lead sources", hint: "Where your contacts come from", path: "/lead-sources", singular: "source", plural: "sources" },
  { slug: "forms", title: "Form templates", hint: "Questionnaires you reuse across projects", path: "/form-templates", singular: "template", plural: "templates" },
];

function summary(count: number, row: ListRow): string {
  if (count === 0) return "None yet";
  return `${count} ${count === 1 ? row.singular : row.plural}`;
}

export default function ListsPage(): React.ReactElement {
  const [summaries, setSummaries] = useState<Record<string, string>>({});

  // Read on every visit, so a change made on one of the pages shows on the way back.
  useEffect(() => {
    ROWS.forEach((row: ListRow) => {
      apiFetch<unknown[]>(row.path)
        .then((items: unknown[]) => setSummaries((prev) => ({ ...prev, [row.slug]: summary(items.length, row) })))
        .catch((err: unknown) => {
          console.error(`Failed to count ${row.title}`, err);
          setSummaries((prev) => ({ ...prev, [row.slug]: "Couldn't load" }));
        });
    });
  }, []);

  return (
    <div>
      <PageHeading
        title="Projects and contacts"
        intro="These lists work as they are. Change them only if your team uses different words."
      />
      <div className={`${listClass} overflow-hidden`}>
        {ROWS.map((row: ListRow) => (
          <Link
            key={row.slug}
            href={`${LISTS_PATH}/${row.slug}`}
            className="flex items-center gap-3 px-3 py-3 hover:bg-[var(--muted)] transition-colors"
          >
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-medium">{row.title}</span>
              <span className="block text-xs text-[var(--muted-foreground)]">{row.hint}</span>
            </span>
            <span className="shrink-0 text-sm text-[var(--muted-foreground)]">{summaries[row.slug] ?? ""}</span>
            <ChevronRight size={16} className="shrink-0 text-[var(--muted-foreground)]" />
          </Link>
        ))}
      </div>
    </div>
  );
}
