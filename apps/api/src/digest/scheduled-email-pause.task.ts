import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@atrium/database";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { ScheduledEmailsPausedEmail } from "@atrium/email";
import { PrismaService } from "../prisma/prisma.service";
import { DEMO_EMAIL_DOMAIN, MailService } from "../mail/mail.service";
import { EmailRenderer } from "../mail/email-renderer";
import { DAY_MS } from "../common/helpers/local-time";

export const INACTIVE_DAYS = 30;
/** Spreads the first run after deploy over a few hours instead of one burst. */
export const MAX_NOTICES_PER_RUN = 25;
const SUBJECT = "We've paused your Atrium weekly emails";

interface PauseCandidate {
  id: string;
  organizationId: string;
  user: { email: string };
  organization: { name: string };
}

/**
 * Switches off the Monday digest and Friday reminder for owners/admins who have been
 * getting them but haven't used the workspace in a month, and tells them once.
 */
@Injectable()
export class ScheduledEmailPauseTask {
  private readonly logger = new Logger(ScheduledEmailPauseTask.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private config: ConfigService,
    private renderer: EmailRenderer,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async run(): Promise<void> {
    try {
      await this.pauseInactive(new Date());
    } catch (err) {
      this.logger.error("Scheduled email pause run failed", err);
    }
  }

  /** Returns how many members were paused this run. */
  async pauseInactive(now: Date): Promise<number> {
    const cutoff: Date = new Date(now.getTime() - INACTIVE_DAYS * DAY_MS);
    const where: Prisma.MemberWhereInput = {
      role: { in: ["owner", "admin"] },
      scheduledEmailsPausedAt: null,
      NOT: { user: { email: { endsWith: DEMO_EMAIL_DOMAIN } } },
      // Only people who have actually been receiving one of the emails.
      OR: [
        { mondayDigest: true, mondayDigestSentAt: { not: null } },
        { weeklyUpdateReminders: true, weeklyReminderSentAt: { not: null } },
      ],
      // The person, not just this membership, has been quiet: no visit to any of their
      // workspaces (lastSeenAt is per workspace), no API key use and no MCP token issued.
      // The createdAt floor means someone who just joined is never paused.
      createdAt: { lt: cutoff },
      user: {
        members: { none: { lastSeenAt: { gte: cutoff } } },
        apiKeys: { none: { lastUsedAt: { gte: cutoff } } },
        oauthAccessTokens: { none: { createdAt: { gte: cutoff } } },
      },
    };
    const members: PauseCandidate[] = await this.prisma.member.findMany({
      where,
      take: MAX_NOTICES_PER_RUN,
      orderBy: { createdAt: "asc" },
      select: { id: true, organizationId: true, user: { select: { email: true } }, organization: { select: { name: true } } },
    });

    let paused: number = 0;
    for (const member of members) {
      // Claim first so two API instances never both send the notice.
      const { count } = await this.prisma.member.updateMany({
        where: { id: member.id, scheduledEmailsPausedAt: null },
        data: { mondayDigest: false, weeklyUpdateReminders: false, scheduledEmailsPausedAt: now },
      });
      if (count === 0) continue;
      paused++;
      // The pause stands even if the notice fails: retrying hourly would only repeat a mail misconfiguration.
      if (!(await this.notify(member))) {
        this.logger.warn(`Pause notice not sent for member ${member.id}; emails stay paused`);
      }
    }

    if (paused > 0) this.logger.log(`Paused scheduled emails for ${paused} member(s)`);
    return paused;
  }

  private async notify(member: PauseCandidate): Promise<boolean> {
    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    try {
      const html: string = await this.renderer.render(
        ScheduledEmailsPausedEmail({
          organizationName: member.organization.name,
          settingsUrl: `${webUrl}/dashboard/settings/account#notifications`,
        }),
      );
      // Pass the workspace so self-hosted installs use their own mail settings.
      const result: { sent: boolean } = await this.mail.send(member.user.email, SUBJECT, html, member.organizationId);
      return result.sent;
    } catch (err) {
      this.logger.error(`Failed to send pause notice for member ${member.id}`, err);
      return false;
    }
  }
}
