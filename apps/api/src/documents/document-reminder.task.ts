import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { MAX_DOCUMENT_REMINDERS } from "@atrium/shared";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { DocumentAuditService } from "./document-audit.service";

@Injectable()
export class DocumentReminderTask {
  private readonly logger = new Logger(DocumentReminderTask.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private auditService: DocumentAuditService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async sendReminders() {
    const now = new Date();

    // Find pending documents with reminders enabled
    const docs = await this.prisma.document.findMany({
      where: {
        status: "pending",
        reminderEnabled: true,
        // Internal documents (from before a potential contract was won) aren't the client's to review.
        internal: false,
        sentAt: { not: null },
        reminderCount: { lt: MAX_DOCUMENT_REMINDERS },
      },
      include: {
        responses: { select: { userId: true } },
        project: { select: { clients: { select: { userId: true } } } },
      },
    });

    let sent = 0;
    for (const doc of docs) {
      // Check if reminder is due
      const lastReminder = doc.lastReminderAt || doc.sentAt;
      if (!lastReminder) continue;

      const intervalMs = doc.reminderIntervalDays * 24 * 60 * 60 * 1000;
      const nextReminderAt = new Date(lastReminder.getTime() + intervalMs);
      if (now < nextReminderAt) continue;

      // Don't send if expired
      if (doc.expiresAt && now > doc.expiresAt) continue;

      const responded = new Set(doc.responses.map((r) => r.userId));
      const waiting: boolean = doc.project.clients.some((c) => !responded.has(c.userId));

      // Claim first so other API instances skip it: only one of them still finds the
      // values read above. With nobody to remind, the clock restarts without using one up.
      const { count } = await this.prisma.document.updateMany({
        where: {
          id: doc.id,
          status: "pending",
          sentAt: doc.sentAt,
          lastReminderAt: doc.lastReminderAt,
          reminderCount: doc.reminderCount,
        },
        data: { lastReminderAt: now, ...(waiting ? { reminderCount: { increment: 1 } } : {}) },
      });
      if (count !== 1 || !waiting) continue;

      this.notifications.notifyDocumentReminder(doc.id);
      this.auditService.log(doc.id, "reminder_sent");
      sent++;
    }

    if (sent > 0) {
      this.logger.log(`Sent ${sent} document reminder(s)`);
    }
  }
}
