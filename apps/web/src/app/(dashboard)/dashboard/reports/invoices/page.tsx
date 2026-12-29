"use client";

import Link from "next/link";
import { useState } from "react";
import type { ReactElement } from "react";
import { formatCurrency } from "@/lib/format";
import { dueDay, invoiceHref, type UnpaidInvoice } from "@/lib/unpaid-invoices";
import { ReportTable, ReportView } from "../report-view";
import { PaidInvoices } from "./paid-invoices";

interface AgingReport {
  currencies: {
    currency: string;
    totalCents: number;
    buckets: { bucket: string; invoices: number; totalCents: number }[];
  }[];
  invoices: UnpaidInvoice[];
}

export default function InvoicesReportPage(): ReactElement {
  const [paid, setPaid] = useState<boolean>(false);

  return (
    <div className="space-y-6">
      <div role="group" aria-label="Show" className="inline-flex rounded-lg border border-[var(--border)] p-0.5 text-sm">
        {[false, true].map((value) => (
          <button
            key={String(value)}
            type="button"
            aria-pressed={paid === value}
            onClick={() => setPaid(value)}
            className={`px-3 py-1.5 rounded-md ${
              paid === value ? "bg-[var(--muted)] font-medium" : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            }`}
          >
            {value ? "Paid" : "Unpaid"}
          </button>
        ))}
      </div>
      {paid ? <PaidInvoices /> : <UnpaidInvoices />}
    </div>
  );
}

function UnpaidInvoices(): ReactElement {
  return (
    <ReportView<AgingReport>
      title="Unpaid invoices"
      description="Invoices you've sent that aren't paid yet, by how long they are past due."
      path="/reports/invoices"
    >
      {({ currencies, invoices }) => (
        <>
          {invoices.length > 0 && (
            <ReportTable
              label="Unpaid invoices"
              headers={["Invoice", "Project", "Due", "Days overdue", "Amount"]}
              rows={invoices.map((i) => {
                const href: string | null = invoiceHref(i);
                return [
                  href ? (
                    <Link key="invoice" href={href} className="font-medium text-[var(--primary)] hover:underline">{i.invoiceNumber}</Link>
                  ) : i.invoiceNumber,
                  i.projectName ?? "—",
                  i.dueDate ? dueDay(i.dueDate) : "—",
                  i.daysOverdue ?? "—",
                  formatCurrency(i.totalCents, i.currency),
                ];
              })}
            />
          )}
          {currencies.map(({ currency, totalCents, buckets }) => (
            <section key={currency} className="space-y-2">
              <h2 className="text-sm font-medium">
                {currency.toUpperCase()}: {formatCurrency(totalCents, currency)}
              </h2>
              <ReportTable
                label={`Unpaid in ${currency.toUpperCase()}`}
                headers={["Past due", "Invoices", "Amount"]}
                rows={buckets.map((b) => [b.bucket, b.invoices, formatCurrency(b.totalCents, currency)])}
              />
            </section>
          ))}
        </>
      )}
    </ReportView>
  );
}
