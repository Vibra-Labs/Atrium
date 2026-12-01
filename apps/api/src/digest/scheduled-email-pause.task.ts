import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@atrium/database";
import { ConfigService } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { ScheduledEmailsPausedEmail } from "@atrium/email";
import { PrismaService } from "../prisma/prisma.service";
import { DEMO_EMAIL_DOMAIN, MailService } from "../mail/mail.service";
import { EmailRenderer } from "../mail/email-renderer";
import { DAY_MS } from "../common/helpers/local-time";

export const INACTIVE_DAYS: number = 30;
/** People per run: spreads the first run after deploy over a few hours instead of one burst. */
export const MAX_NOTICES_PER_RUN: number = 25;
const SUBJECT: string = "We've paused your Atrium weekly emails";

interface PausedMembership {
  id: string;
  organizationId: string;
  mondayDigest: boolean;
  weeklyUpdateReminders: boolean;
  user: { email: string };
  organization: { name: string };
}

/** Memberships that get one of the emails and belong to someone who has been quiet everywhere. */
function eligible(cutoff: Date): Prisma.MemberWhereInput {
  return {
    role: { in: ["owner", "admin"] },
    scheduledEmailsPausedAt: null,
    NOT: { user: { email: { endsWith: DEMO_EMAIL_DOMAIN, mode: "insensitive" } } },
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
}

/**
 * Switches off the Monday digest and Friday reminder for owners/admins who have been
 * getting them but haven't used Atrium in a month, and tells each person once.
 */
@Injectable()
export class ScheduledEmailPauseTask {
  private readonly logger: Logger = new Logger(ScheduledEmailPauseTask.name);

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

  /** Returns how many memberships were paused this run. */
  async pauseInactive(now: Date): Promise<number> {
    const where: Prisma.MemberWhereInput = eligible(new Date(now.getTime() - INACTIVE_DAYS * DAY_MS));
    const people: { userId: string }[] = await this.prisma.member.findMany({
      where,
      distinct: ["userId"],
      take: MAX_NOTICES_PER_RUN,
      orderBy: { createdAt: "asc" },
      select: { userId: true },
    });

    let paused: number = 0;
    for (const { userId } of people) {
      const memberships: PausedMembership[] = await this.prisma.member.findMany({
        where: { ...where, userId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          organizationId: true,
          mondayDigest: true,
          weeklyUpdateReminders: true,
          user: { select: { email: true } },
          organization: { select: { name: true } },
        },
      });
      if (memberships.length === 0) continue;

      // Claim with the full eligibility again: two API instances never both send the
      // notice, and a visit or opt-out since the read above is respected.
      const { count } = await this.prisma.member.updateMany({
        where: { ...where, id: { in: memberships.map((m: PausedMembership) => m.id) } },
        data: { mondayDigest: false, weeklyUpdateReminders: false, scheduledEmailsPausedAt: now },
      });
      if (count === 0) continue;
      paused += count;
      // The pause stands even if the notice fails: retrying hourly would only repeat a mail misconfiguration.
      if (!(await this.notify(memberships))) {
        this.logger.warn(`Pause notice not sent for user ${userId}; emails stay paused`);
      }
    }

    if (paused > 0) this.logger.log(`Paused scheduled emails for ${paused} membership(s)`);
    return paused;
  }

  private async notify(memberships: PausedMembership[]): Promise<boolean> {
    const webUrl: string = this.config.get("WEB_URL", "http://localhost:3000");
    const first: PausedMembership = memberships[0];
    try {
      const html: string = await this.renderer.render(
        ScheduledEmailsPausedEmail({
          organizationNames: memberships.map((m: PausedMembership) => m.organization.name),
          mondayDigest: memberships.some((m: PausedMembership) => m.mondayDigest),
          weeklyReminders: memberships.some((m: PausedMembership) => m.weeklyUpdateReminders),
          settingsUrl: `${webUrl}/dashboard/settings/account#notifications`,
        }),
      );
      // Pass a workspace so self-hosted installs use their own mail settings.
      const result: { sent: boolean } = await this.mail.send(first.user.email, SUBJECT, html, first.organizationId);
      return result.sent;
    } catch (err) {
      this.logger.error(`Failed to send pause notice to ${first.user.email}`, err);
      return false;
    }
  }
}
