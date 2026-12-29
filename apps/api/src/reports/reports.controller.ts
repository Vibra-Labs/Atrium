import { Controller, Get, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { AuthGuard, CurrentOrg, Roles, RolesGuard, contentDisposition, toCsv } from "../common";
import type { CsvColumn } from "../common";
import { ReportsService } from "./reports.service";
import type { AgingInvoice, AgingReport } from "./reports.service";

const EXPORT_LIMIT = { default: { limit: 10, ttl: 60000 } };

const money = (cents: number): string => (cents / 100).toFixed(2);
const day = (date: Date | null): string => date?.toISOString().slice(0, 10) ?? "";

@Controller("reports")
@UseGuards(AuthGuard, RolesGuard)
@Roles("owner", "admin")
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get("invoices")
  invoices(@CurrentOrg("id") orgId: string): Promise<AgingReport> {
    return this.reports.invoiceAging(orgId, new Date());
  }

  @Throttle(EXPORT_LIMIT)
  @Get("invoices/export")
  @Roles("owner")
  async exportInvoices(@CurrentOrg("id") orgId: string, @Res() res: Response): Promise<void> {
    const { invoices } = await this.reports.invoiceAging(orgId, new Date());
    const columns: CsvColumn<AgingInvoice>[] = [
      { header: "Invoice", value: (r) => r.invoiceNumber },
      { header: "Project", value: (r) => r.projectName },
      { header: "Due date", value: (r) => day(r.dueDate) },
      { header: "Days overdue", value: (r) => r.daysOverdue },
      { header: "Age", value: (r) => r.bucket },
      { header: "Currency", value: (r) => r.currency.toUpperCase() },
      { header: "Amount", value: (r) => money(r.totalCents) },
    ];
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", contentDisposition("unpaid-invoices.csv"));
    res.send(toCsv(columns, invoices));
  }
}
