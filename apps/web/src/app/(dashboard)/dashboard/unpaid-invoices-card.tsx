"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatCurrency } from "@/lib/format";
import { dueDay, unpaidInvoiceHref, type UnpaidInvoice } from "@/lib/unpaid-invoices";

const SHOWN = 5;

function dueLabel({ daysOverdue, dueDate }: UnpaidInvoice): string {
  if (daysOverdue) return `${daysOverdue} ${daysOverdue === 1 ? "day" : "days"} overdue`;
  return dueDate ? `Due ${dueDay(dueDate)}` : "No due date";
}

/** Sent invoices that aren't paid yet, most overdue first. Hidden when there are none. */
export function UnpaidInvoicesCard(): React.ReactElement | null {
  const [invoices, setInvoices] = useState<UnpaidInvoice[]>([]);

  useEffect(() => {
    apiFetch<{ invoices: UnpaidInvoice[] }>("/reports/invoices")
      .then((res) => setInvoices(res.invoices))
      .catch((err: unknown) => console.error("Failed to load unpaid invoices", err));
  }, []);

  if (invoices.length === 0) return null;

  return (
    <section
      data-testid="unpaid-invoices-card"
      className="border border-[var(--border)] rounded-2xl bg-[var(--background)] overflow-hidden shadow-sm"
    >
      <div className="flex items-center justify-between p-4 sm:p-5 border-b border-[var(--border)]">
        <h2 className="text-sm sm:text-base font-semibold text-[var(--foreground)]">Unpaid invoices</h2>
        <Link
          href="/dashboard/reports/invoices"
          className="text-xs font-semibold text-[var(--primary)] hover:underline flex items-center gap-1"
        >
          <span>View all {invoices.length > SHOWN ? invoices.length : ""}</span>
          <ChevronRight size={13} />
        </Link>
      </div>
      <ul className="divide-y divide-[var(--border)]">
        {invoices.slice(0, SHOWN).map((inv) => {
          const href: string | null = unpaidInvoiceHref(inv);
          const row = (
            <>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-[var(--foreground)] truncate">{inv.invoiceNumber}</span>
                <span className="block text-xs text-[var(--muted-foreground)] truncate mt-0.5">
                  {inv.projectName ?? "No project"}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-sm font-medium text-[var(--foreground)]">
                  {formatCurrency(inv.totalCents, inv.currency)}
                </span>
                <span
                  className={`block text-xs mt-0.5 ${
                    inv.daysOverdue ? "text-rose-700 dark:text-rose-300" : "text-[var(--muted-foreground)]"
                  }`}
                >
                  {dueLabel(inv)}
                </span>
              </span>
            </>
          );
          const rowClass = "flex items-center gap-3.5 px-4 sm:px-5 py-3";
          return (
            <li key={inv.id}>
              {href ? (
                <Link href={href} className={`${rowClass} hover:bg-[var(--muted)]/40 transition-colors`}>{row}</Link>
              ) : (
                <div className={rowClass}>{row}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
