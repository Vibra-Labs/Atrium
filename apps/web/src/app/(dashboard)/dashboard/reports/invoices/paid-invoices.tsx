"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { Pagination } from "@/components/pagination";
import { apiFetch } from "@/lib/api";
import { useCurrency } from "@/lib/app-config";
import { formatCurrency, invoiceTotal } from "@/lib/format";
import { invoiceHref } from "@/lib/unpaid-invoices";
import { ReportTable } from "../report-view";

interface PaidInvoice {
  id: string;
  invoiceNumber: string;
  projectId: string | null;
  project: { name: string } | null;
  type: string;
  amount: number | null;
  lineItems: { quantity: number; unitPrice: number }[];
  currency: string | null;
  paidAt: string | null;
  paidAmount: number | null;
}

interface PaidPage {
  data: PaidInvoice[];
  meta: { totalPages: number };
}

/** Every paid invoice, latest payment first. */
export function PaidInvoices(): ReactElement {
  const currency = useCurrency();
  const [page, setPage] = useState<number>(1);
  const [result, setResult] = useState<PaidPage | null>(null);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    let stale = false; // a slower, earlier page must not replace the current one
    setError("");
    apiFetch<PaidPage>(`/invoices?status=paid&limit=20&page=${page}`)
      .then((res) => {
        if (!stale) setResult(res);
      })
      .catch((err: unknown) => {
        console.error(err);
        if (!stale) setError("Couldn't load paid invoices. Reload the page to try again.");
      });
    return () => {
      stale = true;
    };
  }, [page]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Paid invoices</h1>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">Invoices that have been paid, latest payment first.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {result === null ? (
        !error && <div className="text-sm text-[var(--muted-foreground)]">Loading…</div>
      ) : result.data.length === 0 ? (
        <p className="text-sm text-[var(--muted-foreground)]">No paid invoices yet.</p>
      ) : (
        <>
          <ReportTable
            label="Paid invoices"
            headers={["Invoice", "Project", "Paid on", "Amount"]}
            rows={result.data.map((i) => {
              const href: string | null = invoiceHref(i);
              return [
                href ? (
                  <Link key="invoice" href={href} className="font-medium text-[var(--primary)] hover:underline">{i.invoiceNumber}</Link>
                ) : i.invoiceNumber,
                i.project?.name ?? "—",
                i.paidAt ? new Date(i.paidAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—",
                formatCurrency(i.paidAmount ?? invoiceTotal(i), i.currency || currency),
              ];
            })}
          />
          <Pagination page={page} totalPages={result.meta.totalPages} onPageChange={setPage} />
        </>
      )}
    </div>
  );
}
