import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@atrium/database";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { InviteNudgeEmail } from "@atrium/email";
import { PrismaService } from "../prisma/prisma.service";
import { DEMO_EMAIL_DOMAIN, MailService } from "../mail/mail.service";
import { EmailRenderer } from "../mail/email-renderer";
import { DAY_MS } from "../common/helpers/local-time";
import { clientInvitedWhere } from "./getting-started";

/** Workspaces this old get the email; the upper bound covers a missed run without emailing old workspaces. */
const MIN_AGE_DAYS = 2;
const MAX_AGE_DAYS = 4;

const OWNER_SELECT = {
  id: true,
  organizationId: true,
  user: { select: { email: true } },
  organization: { select: { name: true } },
} as const;

type NudgeOwner = Prisma.MemberGetPayload<{ select: typeof OWNER_SELECT }>;

/** Emails each owner once, two days after signup, when their workspace still has no client. */
@Injectable()
export class InviteNudgeTask {
  private readonly logger = new Logger(InviteNudgeTask.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
    private config: ConfigService,
    private renderer: EmailRenderer,
  ) {}

  // Daily, mid-morning in the US.
  @Cron("0 15 * * *")
  async run(): Promise<void> {
    try {
      await this.sendNudges(new Date());
    } catch (err) {
      this.logger.error("Invite nudge run failed", err);
    }
  }

  async sendNudges(now: Date): Promise<void> {
    const owners: NudgeOwner[] = await this.prisma.member.findMany({
      where: {
        role: "owner",
        inviteNudgeSentAt: null,
        // Respect the email switches: someone who turned off both, or had them paused, is left alone.
        OR: [{ weeklyUpdateReminders: true }, { mondayDigest: true }],
        scheduledEmailsPausedAt: null,
        NOT: { user: { email: { endsWith: DEMO_EMAIL_DOMAIN, mode: "insensitive" } } },
        organization: {
          createdAt: {
            lte: new Date(now.getTime() - MIN_AGE_DAYS * DAY_MS),
            gt: new Date(now.getTime() - MAX_AGE_DAYS * DAY_MS),
          },
          NOT: clientInvitedWhere(),
        },
      },
      select: OWNER_SELECT,
    });

    const inviteUrl: string = `${this.config.get("WEB_URL", "http://localhost:3000")}/dashboard/contacts?from=invite_nudge_email`;
    let sent: number = 0;
    for (const owner of owners) {
      // Claim first so a second API instance skips this owner. The claim is kept on failure:
      // usually mail isn't configured, and this email is only worth sending once.
      const { count }: { count: number } = await this.prisma.member.updateMany({
        where: { id: owner.id, inviteNudgeSentAt: null },
        data: { inviteNudgeSentAt: now },
      });
      if (count === 0) continue;

      try {
        const html: string = await this.renderer.render(
          InviteNudgeEmail({ organizationName: owner.organization.name, inviteUrl }),
        );
        // No organizationId: this comes from Atrium itself, not the workspace's own mail settings.
        const result: { sent: boolean } = await this.mail.send(
          owner.user.email,
          `Invite your first client to ${owner.organization.name}`,
          html,
        );
        if (result.sent) sent++;
      } catch (err) {
        this.logger.error(`Invite nudge failed for org ${owner.organizationId}`, err);
      }
    }

    if (sent > 0) this.logger.log(`Sent ${sent} invite nudge email(s)`);
  }
}
