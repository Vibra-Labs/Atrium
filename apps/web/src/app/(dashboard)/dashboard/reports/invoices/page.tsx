"use client";

import Link from "next/link";
import type { ReactElement } from "react";
import { formatCurrency } from "@/lib/format";
import { dueDay, unpaidInvoiceHref, type UnpaidInvoice } from "@/lib/unpaid-invoices";
import { ReportTable, ReportView } from "../report-view";

interface AgingReport {
  currencies: {
    currency: string;
    totalCents: number;
    buckets: { bucket: string; invoices: number; totalCents: number }[];
  }[];
  invoices: UnpaidInvoice[];
}

export default function UnpaidInvoicesReportPage(): ReactElement {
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
                const href: string | null = unpaidInvoiceHref(i);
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
