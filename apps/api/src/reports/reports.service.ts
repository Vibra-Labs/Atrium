import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PrismaService } from "../prisma/prisma.service";
import { getCurrency } from "../common/helpers/currency";
import { DAY_MS, localDate } from "../common/helpers/local-time";

const AGING_BUCKETS = ["Not due yet", "1-30 days", "31-60 days", "61-90 days", "Over 90 days", "No due date"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

export interface AgingInvoice {
  id: string;
  invoiceNumber: string;
  projectId: string | null;
  projectName: string | null;
  dueDate: Date | null;
  daysOverdue: number | null; // null without a due date
  bucket: AgingBucket;
  currency: string;
  totalCents: number;
}

export interface CurrencyAging {
  currency: string;
  totalCents: number;
  buckets: { bucket: AgingBucket; invoices: number; totalCents: number }[];
}

export interface AgingReport {
  currencies: CurrencyAging[];
  invoices: AgingInvoice[];
}

interface InvoiceRow {
  id: string;
  invoiceNumber: string;
  projectId: string | null;
  projectName: string | null;
  dueDate: Date | null;
  currency: string;
  totalCents: bigint | number;
}

function agingBucket(daysOverdue: number | null): AgingBucket {
  if (daysOverdue === null) return "No due date";
  if (daysOverdue === 0) return "Not due yet";
  if (daysOverdue <= 30) return "1-30 days";
  if (daysOverdue <= 60) return "31-60 days";
  if (daysOverdue <= 90) return "61-90 days";
  return "Over 90 days";
}

/** Workspace-wide figures for the Reports pages. Amounts in different currencies are never added together. */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  /** Sent, unpaid invoices by how long they are past due, per currency, and the invoices themselves, most overdue first. */
  async invoiceAging(orgId: string, now: Date): Promise<AgingReport> {
    const settings = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
      select: { currency: true, timezone: true },
    });
    const today: number = Date.parse(localDate(now, settings?.timezone));
    const rows: InvoiceRow[] = await this.unpaidRows(orgId);

    const byCurrency = new Map<string, CurrencyAging>();
    const agingIn = (code: string): CurrencyAging => {
      let found: CurrencyAging | undefined = byCurrency.get(code);
      if (!found) {
        found = { currency: code, totalCents: 0, buckets: AGING_BUCKETS.map((bucket) => ({ bucket, invoices: 0, totalCents: 0 })) };
        byCurrency.set(code, found);
      }
      return found;
    };
    agingIn(settings?.currency || getCurrency(this.config)); // the workspace's own currency comes first
    const invoices: AgingInvoice[] = rows.map((row) => {
      // A due date is a calendar day, stored at midnight UTC.
      const daysOverdue: number | null = row.dueDate
        ? Math.max(0, Math.round((today - Date.parse(row.dueDate.toISOString().slice(0, 10))) / DAY_MS))
        : null;
      const totalCents = Number(row.totalCents);
      const bucket: AgingBucket = agingBucket(daysOverdue);
      const aging: CurrencyAging = agingIn(row.currency);
      const entry = aging.buckets[AGING_BUCKETS.indexOf(bucket)];
      aging.totalCents += totalCents;
      entry.invoices += 1;
      entry.totalCents += totalCents;
      return { ...row, daysOverdue, bucket, totalCents };
    });
    // Rows arrive by due date, so invoices that aren't due yet stay soonest first.
    invoices.sort((a, b) => (b.daysOverdue ?? -1) - (a.daysOverdue ?? -1));
    return { currencies: [...byCurrency.values()], invoices };
  }

  /** One row per sent, unpaid invoice with its total. */
  private unpaidRows(orgId: string): Promise<InvoiceRow[]> {
    return this.prisma.$queryRaw<InvoiceRow[]>`
      SELECT i.id, i."invoiceNumber", i."projectId", p.name AS "projectName", i."dueDate",
        COALESCE(i."currency", ${getCurrency(this.config)}) AS currency,
        CASE WHEN i.type = 'uploaded' THEN COALESCE(i.amount, 0) ELSE COALESCE(
          (SELECT SUM(li.quantity * li."unitPrice") FROM "invoice_line_item" li WHERE li."invoiceId" = i.id), 0
        ) END AS "totalCents"
      FROM "invoice" i
      LEFT JOIN "project" p ON p.id = i."projectId"
      WHERE i."organizationId" = ${orgId} AND i.status IN ('sent', 'overdue')
      ORDER BY i."dueDate", i.id
    `;
  }
}
