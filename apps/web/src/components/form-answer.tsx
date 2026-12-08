"use client";

import { Paperclip } from "lucide-react";
import { downloadFile } from "@/lib/download";
import type { AnswerFile, FormField } from "@/lib/form-builder";

/** One answer, as the team and the client both see it. A file answer downloads the file. */
export function FormAnswer({
  field,
  value,
  files,
  emptyText,
}: {
  field: FormField;
  value: string | undefined;
  files: AnswerFile[];
  emptyText: string;
}): React.ReactElement {
  if (!value) return <dd className="text-sm text-[var(--muted-foreground)]">{emptyText}</dd>;
  if (field.type === "date") {
    // Midday local time, so no timezone moves a YYYY-MM-DD answer onto the day before.
    const shown: string = new Date(`${value}T12:00:00`).toLocaleDateString(undefined, { dateStyle: "medium" });
    return <dd className="text-sm">{shown}</dd>;
  }
  if (field.type !== "file") return <dd className="text-sm whitespace-pre-wrap">{value}</dd>;

  const file: AnswerFile | undefined = files.find((f: AnswerFile) => f.id === value);
  if (!file) return <dd className="text-sm text-[var(--muted-foreground)]">File removed</dd>;
  return (
    <dd>
      <button
        type="button"
        onClick={() =>
          void downloadFile(file.id, file.filename).catch((err: unknown) => console.error("Failed to download form file", err))
        }
        className="inline-flex items-center gap-1.5 text-sm text-[var(--primary)] hover:underline"
      >
        <Paperclip size={14} />
        {file.filename}
      </button>
    </dd>
  );
}
