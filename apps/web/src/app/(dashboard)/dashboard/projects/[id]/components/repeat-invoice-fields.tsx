"use client";

import {
  REPEAT_OPTIONS,
  defaultNextInvoice,
  tomorrowDateInput,
  type Recurrence,
  type RepeatDraft,
} from "@/lib/repeat-invoice";

interface RepeatInvoiceFieldsProps {
  value: RepeatDraft;
  onChange: (value: RepeatDraft) => void;
}

const INPUT_CLASS: string =
  "w-full mt-1 px-3 py-2 border border-[var(--border)] rounded-lg bg-[var(--background)] text-sm";

/** The Repeat options on the create-invoice form: how often, the next day, and automatic sending. */
export function RepeatInvoiceFields({ value, onChange }: RepeatInvoiceFieldsProps): React.ReactElement {
  return (
    <div>
      <label htmlFor="new-invoice-repeat" className="text-sm text-[var(--muted-foreground)]">
        Repeat
      </label>
      <select
        id="new-invoice-repeat"
        value={value.recurrence}
        // A new repeat goes back to the default next day.
        onChange={(e) => onChange({ ...value, recurrence: e.target.value as Recurrence | "", nextIssueOn: "" })}
        className={INPUT_CLASS}
      >
        {REPEAT_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {value.recurrence && (
        <div className="mt-2 space-y-2">
          <div>
            <label htmlFor="new-invoice-next-on" className="text-sm text-[var(--muted-foreground)]">
              Next invoice on
            </label>
            <input
              id="new-invoice-next-on"
              type="date"
              min={tomorrowDateInput()}
              value={value.nextIssueOn || defaultNextInvoice(value.recurrence)}
              onChange={(e) => onChange({ ...value, nextIssueOn: e.target.value })}
              className={INPUT_CLASS}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={value.autoSend}
              onChange={(e) => onChange({ ...value, autoSend: e.target.checked })}
            />
            Send automatically
          </label>
          <p className="text-xs text-[var(--muted-foreground)]">
            {value.autoSend
              ? "This invoice covers this period. After that, each period a new invoice with the same items is sent to this project's clients."
              : "This invoice covers this period. After that, each period a new draft invoice with the same items is created, and you're told it's ready to review and send."}
          </p>
        </div>
      )}
    </div>
  );
}
