/** A sent invoice that isn't paid yet, from GET /reports/invoices (most overdue first). */
export interface UnpaidInvoice {
  id: string;
  invoiceNumber: string;
  projectId: string | null;
  projectName: string | null;
  dueDate: string | null;
  daysOverdue: number | null; // null without a due date
  currency: string;
  totalCents: number;
}

/** The invoice, opened in its project. Null without a project, because invoices only have a page there. */
export function invoiceHref(invoice: { id: string; projectId: string | null }): string | null {
  return invoice.projectId ? `/dashboard/projects/${invoice.projectId}?tab=invoices&invoice=${invoice.id}` : null;
}

/** A due date is a calendar day stored at midnight UTC, so it's read in UTC. */
export function dueDay(date: string): string {
  return new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
