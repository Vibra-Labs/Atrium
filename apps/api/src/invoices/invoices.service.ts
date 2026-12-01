import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import type { Invoice, InvoiceLineItem } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { ContactSyncService } from "../contact-sync/contact-sync.service";
import { calculateInvoiceTotal } from "../payments/invoice-total";
import { paginationArgs, paginatedResponse } from "../common";
import { localDate } from "../common/helpers/local-time";
import { CreateInvoiceDto, CreateUploadedInvoiceDto, UpdateInvoiceDto, InvoiceListQueryDto } from "./invoices.dto";
import { firstPeriodAfter, issueDateOn, nextIssueDate, type Recurrence } from "./recurrence";

interface InvoiceWhereInput {
  organizationId?: string;
  projectId?: string;
  status?: string;
}

/** A date-only value is stored at noon UTC so it reads as the same day in every timezone. */
function parsePaidAt(value: string): Date {
  return new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00.000Z` : value);
}

interface RepeatSchedule {
  nextIssueAt: Date;
  recurrenceDay: number;
}

/**
 * When the next invoice is issued, and the day of the month later ones keep to.
 * Without a chosen day it's one period after `today` (the workspace's date), keeping
 * today's day of the month so a schedule started on the 31st stays at month-end.
 * A chosen day must be after today: the invoice being saved already covers today,
 * so another one then would bill the client twice.
 */
function repeatSchedule(recurrence: Recurrence, nextIssueOn: string | undefined, today: string): RepeatSchedule {
  if (nextIssueOn === undefined) {
    const start: Date = issueDateOn(today);
    return { nextIssueAt: nextIssueDate(start, recurrence), recurrenceDay: start.getUTCDate() };
  }
  const nextIssueAt: Date = issueDateOn(nextIssueOn);
  if (Number.isNaN(nextIssueAt.getTime()) || nextIssueOn.slice(0, 10) <= today) {
    throw new BadRequestException("The next invoice has to be after today");
  }
  return { nextIssueAt, recurrenceDay: nextIssueAt.getUTCDate() };
}

interface NotRepeating {
  recurrence: null;
  nextIssueAt: null;
  recurrenceDay: null;
  autoSend: false;
}

export const NOT_REPEATING: NotRepeating = { recurrence: null, nextIssueAt: null, recurrenceDay: null, autoSend: false };

type RepeatFields = NotRepeating | ({ recurrence: Recurrence; autoSend: boolean } & RepeatSchedule);

const AUTO_SEND_NEEDS_PROJECT: string = "Only an invoice on a project can send itself";
const AUTO_SEND_NEEDS_REPEAT: string = "Only a repeating invoice can send itself";

// Statuses a portal client must never see (list, detail, PDF).
export const CLIENT_HIDDEN_STATUSES: string[] = ["draft", "cancelled"];

@Injectable()
export class InvoicesService {
  private readonly logger = new Logger(InvoicesService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private contactSync: ContactSyncService,
  ) {}

  async create(
    dto: CreateInvoiceDto,
    orgId: string,
    origin: { recurringFromId?: string } = {},
    retries: number = 0,
  ): Promise<Invoice & { lineItems: InvoiceLineItem[] }> {
    if (dto.projectId) {
      const project = await this.prisma.project.findFirst({
        where: { id: dto.projectId, organizationId: orgId },
        select: { id: true, pursuit: { select: { outcome: true } } },
      });
      if (!project) {
        throw new ForbiddenException("Project does not belong to this organization");
      }
      if (project.pursuit && project.pursuit.outcome !== "won") {
        throw new BadRequestException("This is a potential contract. Mark it won before invoicing");
      }
    }
    if (dto.autoSend && !dto.recurrence) throw new BadRequestException(AUTO_SEND_NEEDS_REPEAT);
    if (dto.autoSend && !dto.projectId) throw new BadRequestException(AUTO_SEND_NEEDS_PROJECT);
    const repeat: RepeatFields = dto.recurrence
      ? {
          recurrence: dto.recurrence,
          ...repeatSchedule(dto.recurrence, dto.nextIssueOn, await this.workspaceToday(orgId)),
          autoSend: dto.autoSend ?? false,
        }
      : NOT_REPEATING;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lastInvoice = await tx.invoice.findFirst({
          where: { organizationId: orgId },
          orderBy: { invoiceNumber: "desc" },
          select: { invoiceNumber: true },
        });

        let nextNumber = 1;
        if (lastInvoice) {
          const match = lastInvoice.invoiceNumber.match(/INV-(\d+)/);
          if (match) nextNumber = parseInt(match[1], 10) + 1;
        }
        const invoiceNumber = `INV-${String(nextNumber).padStart(4, "0")}`;

        return tx.invoice.create({
          data: {
            invoiceNumber,
            status: "draft",
            dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
            notes: dto.notes,
            projectId: dto.projectId,
            organizationId: orgId,
            ...repeat,
            recurringFromId: origin.recurringFromId,
            lineItems: {
              create: dto.lineItems.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
              })),
            },
          },
          include: { lineItems: true },
        });
      }, { isolationLevel: 'Serializable' });
    } catch (err) {
      if (err instanceof Error && "code" in err && (err as { code: string }).code === "P2002" && retries < 3) {
        return this.create(dto, orgId, origin, retries + 1);
      }
      throw err;
    }
  }

  async createUploaded(dto: CreateUploadedInvoiceDto, fileId: string, orgId: string, retries = 0): Promise<Invoice> {
    if (dto.projectId) {
      const project = await this.prisma.project.findFirst({
        where: { id: dto.projectId, organizationId: orgId },
        select: { id: true, pursuit: { select: { outcome: true } } },
      });
      if (!project) {
        throw new ForbiddenException("Project does not belong to this organization");
      }
      if (project.pursuit && project.pursuit.outcome !== "won") {
        throw new BadRequestException("This is a potential contract. Mark it won before invoicing");
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const lastInvoice = await tx.invoice.findFirst({
          where: { organizationId: orgId },
          orderBy: { invoiceNumber: "desc" },
          select: { invoiceNumber: true },
        });

        let nextNumber = 1;
        if (lastInvoice) {
          const match = lastInvoice.invoiceNumber.match(/INV-(\d+)/);
          if (match) nextNumber = parseInt(match[1], 10) + 1;
        }
        const invoiceNumber = `INV-${String(nextNumber).padStart(4, "0")}`;

        const invoice = await tx.invoice.create({
          data: {
            invoiceNumber,
            type: "uploaded",
            status: "draft",
            amount: dto.amount,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
            notes: dto.notes,
            uploadedFileId: fileId,
            projectId: dto.projectId,
            organizationId: orgId,
          },
          include: { uploadedFile: true },
        });

        return invoice;
      }, { isolationLevel: "Serializable" });
    } catch (err) {
      if (err instanceof Error && "code" in err && (err as { code: string }).code === "P2002" && retries < 3) {
        return this.createUploaded(dto, fileId, orgId, retries + 1);
      }
      throw err;
    }
  }

  // Separate method so we can call notify after createUploaded
  async createUploadedAndNotify(dto: CreateUploadedInvoiceDto, fileId: string, orgId: string): Promise<Invoice> {
    const invoice = await this.createUploaded(dto, fileId, orgId);
    if (invoice.projectId) {
      this.notifications.notifyInvoiceSent(invoice.id);
    }
    return invoice;
  }

  async findAll(orgId: string, query: InvoiceListQueryDto) {
    const { page = 1, limit = 20, projectId, status } = query;
    const where: InvoiceWhereInput = { organizationId: orgId };
    if (projectId) where.projectId = projectId;
    if (status) where.status = status;

    const [data, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        include: {
          lineItems: true,
          uploadedFile: true,
          project: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return paginatedResponse(data, total, page, limit);
  }

  async exportAll(orgId: string) {
    return this.prisma.invoice.findMany({
      where: { organizationId: orgId },
      include: {
        lineItems: true,
        project: { select: { name: true } },
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async findOne(id: string, orgId: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, organizationId: orgId },
      include: {
        lineItems: true,
        uploadedFile: true,
        project: { select: { id: true, name: true } },
      },
    });
    if (!invoice) throw new NotFoundException("Invoice not found");
    return invoice;
  }

  async findMine(userId: string, orgId: string, page = 1, limit = 20, projectId?: string, isPrivileged = false) {
    let projectIds: string[];

    if (isPrivileged) {
      if (projectId) {
        projectIds = [projectId];
      } else {
        const orgProjects = await this.prisma.project.findMany({
          where: { organizationId: orgId, archivedAt: null },
          select: { id: true },
        });
        projectIds = orgProjects.map((p) => p.id);
      }
    } else {
      const clientProjectsWhere: { userId: string; project: { organizationId: string; id?: string } } = {
        userId,
        project: { organizationId: orgId },
      };
      if (projectId) {
        clientProjectsWhere.project.id = projectId;
      }

      const clientProjects = await this.prisma.projectClient.findMany({
        where: clientProjectsWhere,
        select: { projectId: true },
      });
      projectIds = clientProjects.map((pc) => pc.projectId);
    }

    const where = {
      organizationId: orgId,
      projectId: { in: projectIds },
      status: { notIn: CLIENT_HIDDEN_STATUSES },
    };

    const [data, total] = await Promise.all([
      this.prisma.invoice.findMany({
        where,
        include: { lineItems: true, uploadedFile: true },
        orderBy: { createdAt: "desc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.invoice.count({ where }),
    ]);
    return paginatedResponse(data, total, page, limit);
  }

  async findOneMine(id: string, userId: string, orgId: string, isPrivileged = false) {
    const invoice = await this.prisma.invoice.findFirst({
      // Same visibility as findMine: clients never see drafts or cancelled invoices.
      where: { id, organizationId: orgId, status: { notIn: CLIENT_HIDDEN_STATUSES } },
      include: {
        lineItems: true,
        uploadedFile: true,
        project: { select: { id: true, name: true } },
      },
    });
    if (!invoice) throw new NotFoundException("Invoice not found");

    if (!isPrivileged) {
      if (invoice.projectId) {
        const assignment = await this.prisma.projectClient.findFirst({
          where: { projectId: invoice.projectId, userId },
        });
        if (!assignment) {
          throw new ForbiddenException("Not assigned to this project");
        }
      } else {
        throw new ForbiddenException("Not assigned to this project");
      }
    }

    return invoice;
  }

  async update(id: string, dto: UpdateInvoiceDto, orgId: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, organizationId: orgId },
      include: { lineItems: true },
    });
    if (!invoice) throw new NotFoundException("Invoice not found");

    if (dto.status && dto.status !== invoice.status) {
      const allowedTransitions: Record<string, string[]> = {
        draft: ["sent"],
        sent: ["paid", "overdue", "cancelled"],
        overdue: ["paid", "cancelled"],
        paid: [],
        cancelled: [],
      };
      const allowed = allowedTransitions[invoice.status] ?? [];
      if (!allowed.includes(dto.status)) {
        throw new BadRequestException(
          `Cannot transition from '${invoice.status}' to '${dto.status}'`,
        );
      }
    }

    if ((dto.recurrence || dto.nextIssueOn) && invoice.type !== "itemized") {
      throw new BadRequestException("Only itemized invoices can repeat");
    }
    if (dto.autoSend && !invoice.projectId) throw new BadRequestException(AUTO_SEND_NEEDS_PROJECT);
    // Cancelling the invoice stops it repeating. Starting, changing or moving a repeat
    // reschedules the next invoice (one period from now unless a day is given).
    const stopsRepeating: boolean = dto.recurrence === null || dto.status === "cancelled";
    const recurrence: Recurrence | null = dto.recurrence ?? (invoice.recurrence as Recurrence | null);
    if (dto.nextIssueOn && !stopsRepeating && !recurrence) {
      throw new BadRequestException("This invoice doesn't repeat");
    }
    if (dto.autoSend && (stopsRepeating || !recurrence)) throw new BadRequestException(AUTO_SEND_NEEDS_REPEAT);
    // Re-sending the repeat it already has leaves the schedule alone, so no period is skipped.
    const reschedules: boolean = (!!dto.recurrence && dto.recurrence !== invoice.recurrence) || !!dto.nextIssueOn;
    const recurrenceFields: Partial<RepeatFields> = stopsRepeating
      ? NOT_REPEATING
      : {
          ...(recurrence && reschedules
            ? { recurrence, ...repeatSchedule(recurrence, dto.nextIssueOn, await this.workspaceToday(orgId)) }
            : {}),
          ...(dto.autoSend !== undefined ? { autoSend: dto.autoSend } : {}),
        };

    const isTransitionToSent =
      dto.status === "sent" && invoice.status !== "sent";

    // A repeating draft doesn't issue later invoices. Sent after its next date has passed,
    // its schedule moves to the first period after today rather than sending the backlog.
    const now: Date = new Date();
    const catchUpFields: { nextIssueAt?: Date } =
      isTransitionToSent && !reschedules && !stopsRepeating && recurrence && invoice.nextIssueAt && invoice.nextIssueAt <= now
        ? {
            nextIssueAt: firstPeriodAfter(
              invoice.nextIssueAt,
              recurrence,
              invoice.recurrenceDay ?? invoice.nextIssueAt.getUTCDate(),
              now,
            ),
          }
        : {};

    const isTransitionToPaid = dto.status === "paid" && invoice.status !== "paid";
    const paidFields = isTransitionToPaid
      ? {
          paidAt: dto.paidAt ? parsePaidAt(dto.paidAt) : new Date(),
          paidAmount: calculateInvoiceTotal({
            type: invoice.type,
            amount: invoice.amount,
            lineItems: dto.lineItems ?? invoice.lineItems,
          }),
        }
      : {};

    const dueDateValue =
      dto.dueDate === null
        ? null
        : dto.dueDate
          ? new Date(dto.dueDate)
          : undefined;

    let updated;

    if (dto.lineItems) {
      updated = await this.prisma.$transaction(async (tx) => {
        await tx.invoiceLineItem.deleteMany({
          where: { invoiceId: id, invoice: { organizationId: orgId } },
        });
        return tx.invoice.update({
          where: { id, organizationId: orgId },
          data: {
            status: dto.status,
            dueDate: dueDateValue,
            notes: dto.notes,
            ...paidFields,
            ...recurrenceFields,
            ...catchUpFields,
            lineItems: {
              create: dto.lineItems!.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
              })),
            },
          },
          include: { lineItems: true },
        });
      });
    } else {
      updated = await this.prisma.invoice.update({
        where: { id, organizationId: orgId },
        data: {
          status: dto.status,
          dueDate: dueDateValue,
          notes: dto.notes,
          ...paidFields,
          ...recurrenceFields,
          ...catchUpFields,
        },
        include: { lineItems: true },
      });
    }

    if (isTransitionToSent) {
      this.notifications.notifyInvoiceSent(id);
    }

    if (isTransitionToPaid) {
      try {
        await this.contactSync.recordInvoicePaid(id);
      } catch (err) {
        Sentry.captureException(err);
        this.logger.error("Failed to record invoice paid on contact", err);
      }
    }

    return updated;
  }

  /** Today's date in the workspace's timezone (UTC when none is set). */
  private async workspaceToday(orgId: string): Promise<string> {
    const settings: { timezone: string | null } | null = await this.prisma.systemSettings.findUnique({
      where: { organizationId: orgId },
      select: { timezone: true },
    });
    return localDate(new Date(), settings?.timezone);
  }

  async remove(id: string, orgId: string) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!invoice) throw new NotFoundException("Invoice not found");

    if (invoice.stripePaymentIntentId) {
      throw new BadRequestException(
        "Cannot delete an invoice that was paid via Stripe. The payment record must be preserved.",
      );
    }

    await this.prisma.invoice.delete({ where: { id, organizationId: orgId } });
  }

  async getStats(orgId: string, projectId?: string) {
    const where: InvoiceWhereInput = { organizationId: orgId };
    if (projectId) where.projectId = projectId;

    const [counts, totals] = await Promise.all([
      this.prisma.invoice.groupBy({
        by: ["status"],
        where,
        _count: true,
      }),
      projectId
        ? this.prisma.$queryRaw<
            Array<{ status: string; total: bigint | number }>
          >`
          SELECT i.status,
            COALESCE(SUM(
              CASE WHEN i.type = 'uploaded' THEN COALESCE(i.amount, 0)
                   ELSE COALESCE(li.quantity * li."unitPrice", 0)
              END
            ), 0) as total
          FROM "invoice" i
          LEFT JOIN "invoice_line_item" li ON li."invoiceId" = i.id
          WHERE i."organizationId" = ${orgId} AND i."projectId" = ${projectId}
          GROUP BY i.status
        `
        : this.prisma.$queryRaw<
            Array<{ status: string; total: bigint | number }>
          >`
          SELECT i.status,
            COALESCE(SUM(
              CASE WHEN i.type = 'uploaded' THEN COALESCE(i.amount, 0)
                   ELSE COALESCE(li.quantity * li."unitPrice", 0)
              END
            ), 0) as total
          FROM "invoice" i
          LEFT JOIN "invoice_line_item" li ON li."invoiceId" = i.id
          WHERE i."organizationId" = ${orgId}
          GROUP BY i.status
        `,
    ]);

    const totalInvoices = counts.reduce((sum, c) => sum + c._count, 0);

    let totalAmount = 0;
    let paidAmount = 0;
    let outstandingAmount = 0;

    for (const row of totals) {
      const amount = Number(row.total);
      totalAmount += amount;
      if (row.status === "paid") {
        paidAmount += amount;
      } else if (row.status === "sent" || row.status === "overdue") {
        outstandingAmount += amount;
      }
    }

    const overdueCount = counts.find((c) => c.status === "overdue")?._count ?? 0;
    const sentCount = counts.find((c) => c.status === "sent")?._count ?? 0;
    const openCount = sentCount + overdueCount;

    return { totalInvoices, totalAmount, paidAmount, outstandingAmount, openCount, overdueCount };
  }
}
