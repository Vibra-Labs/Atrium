import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import { InvoicesService } from "./invoices.service";
import { nextIssueDate, type Recurrence } from "./recurrence";

interface RepeatingInvoice {
  id: string;
  organizationId: string;
  projectId: string | null;
  notes: string | null;
  recurrence: string | null;
  nextIssueAt: Date | null;
  createdAt: Date;
  dueDate: Date | null;
  lineItems: { description: string; quantity: number; unitPrice: number }[];
}

/** Issues a draft copy of each repeating invoice when its period comes round. */
@Injectable()
export class RecurringInvoiceTask {
  private readonly logger: Logger = new Logger(RecurringInvoiceTask.name);

  constructor(
    private prisma: PrismaService,
    private invoices: InvoicesService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async run(): Promise<void> {
    try {
      await this.issueDue(new Date());
    } catch (err) {
      this.logger.error("Recurring invoice run failed", err);
    }
  }

  /** Returns how many copies were issued this run. */
  async issueDue(now: Date): Promise<number> {
    const due: RepeatingInvoice[] = await this.prisma.invoice.findMany({
      where: { type: "itemized", recurrence: { not: null }, nextIssueAt: { lte: now }, status: { not: "cancelled" } },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        notes: true,
        recurrence: true,
        nextIssueAt: true,
        createdAt: true,
        dueDate: true,
        lineItems: { select: { description: true, quantity: true, unitPrice: true } },
      },
    });

    let issued: number = 0;
    for (const template of due) {
      if (!template.recurrence || !template.nextIssueAt) continue;
      const issuedFor: Date = template.nextIssueAt;
      const following: Date = nextIssueDate(issuedFor, template.recurrence as Recurrence);
      // Move the schedule on first: two API instances never issue the same period twice.
      const { count } = await this.prisma.invoice.updateMany({
        where: { id: template.id, nextIssueAt: issuedFor },
        data: { nextIssueAt: following },
      });
      if (count === 0) continue;

      try {
        await this.invoices.create(
          {
            projectId: template.projectId ?? undefined,
            notes: template.notes ?? undefined,
            dueDate: this.dueDateFor(template, now),
            lineItems: template.lineItems,
          },
          template.organizationId,
          { recurringFromId: template.id },
        );
        issued++;
      } catch (err) {
        // Put the schedule back so this period is retried on the next run.
        this.logger.error(`Failed to issue repeating invoice ${template.id}`, err);
        await this.prisma.invoice
          .updateMany({ where: { id: template.id, nextIssueAt: following }, data: { nextIssueAt: issuedFor } })
          .catch((restoreErr: unknown) => this.logger.error(`Failed to restore schedule for ${template.id}`, restoreErr));
      }
    }

    if (issued > 0) this.logger.log(`Issued ${issued} repeating invoice(s)`);
    return issued;
  }

  /** Same payment terms as the original: if it was due N days after creation, so is the copy. */
  private dueDateFor(template: RepeatingInvoice, issuedAt: Date): string | undefined {
    if (!template.dueDate) return undefined;
    const termMs: number = template.dueDate.getTime() - template.createdAt.getTime();
    return new Date(issuedAt.getTime() + termMs).toISOString();
  }
}
