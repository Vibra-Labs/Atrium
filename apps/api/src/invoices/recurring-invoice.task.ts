import { HttpException, Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { localDate } from "../common/helpers/local-time";
import { InvoicesService } from "./invoices.service";
import { NOT_REPEATING } from "./repeat-changes";
import { dueDateAfter, nextIssueDate, paymentTermDays, type Recurrence } from "./recurrence";

interface RepeatingInvoice {
  id: string;
  organizationId: string;
  projectId: string | null;
  notes: string | null;
  recurrence: string | null;
  nextIssueAt: Date | null;
  createdAt: Date;
  dueDate: Date | null;
  recurrenceDay: number | null;
  autoSend: boolean;
  currency: string | null;
  lineItems: { description: string; quantity: number; unitPrice: number }[];
}

/**
 * Issues a copy of each repeating invoice when its period comes round: sent to the
 * client when the invoice sends itself, otherwise a draft the team is told about.
 */
@Injectable()
export class RecurringInvoiceTask {
  private readonly logger: Logger = new Logger(RecurringInvoiceTask.name);

  constructor(
    private prisma: PrismaService,
    private invoices: InvoicesService,
    private notifications: NotificationsService,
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
      // A repeating invoice still in draft waits: its later periods mustn't reach the client first.
      where: {
        type: "itemized",
        recurrence: { not: null },
        nextIssueAt: { lte: now },
        status: { notIn: ["draft", "cancelled"] },
      },
      select: {
        id: true,
        organizationId: true,
        projectId: true,
        notes: true,
        recurrence: true,
        nextIssueAt: true,
        createdAt: true,
        dueDate: true,
        recurrenceDay: true,
        autoSend: true,
        currency: true,
        lineItems: { select: { description: true, quantity: true, unitPrice: true } },
      },
    });

    let issued: number = 0;
    for (const template of due) {
      if (!template.recurrence || !template.nextIssueAt) continue;
      const issuedFor: Date = template.nextIssueAt;
      const following: Date = nextIssueDate(
        issuedFor,
        template.recurrence as Recurrence,
        template.recurrenceDay ?? undefined,
      );
      // Move the schedule on first: two API instances never issue the same period twice.
      const { count } = await this.prisma.invoice.updateMany({
        where: { id: template.id, nextIssueAt: issuedFor },
        data: { nextIssueAt: following },
      });
      if (count === 0) continue;

      let copyId: string;
      try {
        const copy: { id: string } = await this.invoices.create(
          {
            projectId: template.projectId ?? undefined,
            notes: template.notes ?? undefined,
            dueDate: await this.dueDateFor(template, issuedFor),
            lineItems: template.lineItems,
          },
          template.organizationId,
          { recurringFromId: template.id, currency: template.currency },
        );
        copyId = copy.id;
        issued++;
      } catch (err) {
        this.logger.error(`Failed to issue repeating invoice ${template.id}`, err);
        await this.handleIssueFailure(template.id, err, issuedFor, following);
        continue;
      }
      await this.deliver(copyId, template);
    }

    if (issued > 0) this.logger.log(`Issued ${issued} repeating invoice(s)`);
    return issued;
  }

  /**
   * Sends the copy when the invoice sends itself. Otherwise, or when it can't be sent
   * (sending failed, or the project has no clients), tells the team it's waiting as a draft.
   */
  private async deliver(copyId: string, template: RepeatingInvoice): Promise<void> {
    if (!template.autoSend) {
      this.notifications.notifyRecurringInvoiceReady(copyId, false);
      return;
    }
    try {
      // A project removed since, or one with no clients, leaves nobody to send to.
      const clients: number = template.projectId
        ? await this.prisma.projectClient.count({ where: { projectId: template.projectId } })
        : 0;
      if (clients > 0) {
        await this.invoices.update(copyId, { status: "sent" }, template.organizationId);
        return;
      }
      this.logger.warn(`Repeating invoice copy ${copyId} has no clients to send to; left as a draft`);
    } catch (err) {
      this.logger.error(`Failed to send repeating invoice copy ${copyId}; left as a draft`, err);
    }
    this.notifications.notifyRecurringInvoiceReady(copyId, true);
  }

  /**
   * A rejected invoice (say its project became an unwon potential contract) would fail
   * every hour forever, so the repeat stops and the team is told why. Anything else,
   * like a database outage, puts the schedule back so the period is retried next hour.
   */
  private async handleIssueFailure(templateId: string, err: unknown, issuedFor: Date, following: Date): Promise<void> {
    try {
      if (err instanceof HttpException && err.getStatus() < 500) {
        await this.prisma.invoice.updateMany({ where: { id: templateId }, data: NOT_REPEATING });
        this.notifications.notifyRecurringInvoiceStopped(templateId, err.message);
        return;
      }
      await this.prisma.invoice.updateMany({
        where: { id: templateId, nextIssueAt: following },
        data: { nextIssueAt: issuedFor },
      });
    } catch (updateErr) {
      this.logger.error(`Failed to update schedule for ${templateId} after a failed issue`, updateErr);
    }
  }

  /**
   * Same payment terms as the original: due as many days after its period as the original
   * was after the day it was created, counted in the workspace's timezone.
   */
  private async dueDateFor(template: RepeatingInvoice, issuedFor: Date): Promise<string | undefined> {
    if (!template.dueDate) return undefined;
    const settings: { timezone: string | null } | null = await this.prisma.systemSettings.findUnique({
      where: { organizationId: template.organizationId },
      select: { timezone: true },
    });
    const createdOn: string = localDate(template.createdAt, settings?.timezone);
    return dueDateAfter(issuedFor, paymentTermDays(createdOn, template.dueDate)).toISOString();
  }
}
