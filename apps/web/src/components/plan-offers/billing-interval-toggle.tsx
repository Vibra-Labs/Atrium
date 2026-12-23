"use client";

import type { BillingInterval } from "@/lib/plan-offers";

interface BillingIntervalToggleProps {
  value: BillingInterval;
  onChange: (interval: BillingInterval) => void;
  /** Whole-percent saving for yearly; 0 hides the badge. */
  savingsPercent: number;
}

/** Monthly or yearly billing for recurring plans. */
export function BillingIntervalToggle({ value, onChange, savingsPercent }: BillingIntervalToggleProps): React.ReactElement {
  const option = (interval: BillingInterval, label: string): React.ReactElement => (
    <button
      type="button"
      role="radio"
      aria-checked={value === interval}
      onClick={() => onChange(interval)}
      className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
        value === interval
          ? "bg-[var(--background)] text-[var(--foreground)] shadow-sm"
          : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex items-center gap-2">
      <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-lg bg-[var(--muted)] p-1">
        {option("month", "Monthly")}
        {option("year", "Yearly")}
      </div>
      {savingsPercent > 0 && (
        <span className="text-[11px] font-semibold text-green-600" data-testid="yearly-savings">
          Save {savingsPercent}% yearly
        </span>
      )}
    </div>
  );
}
