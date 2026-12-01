import { Injectable } from "@nestjs/common";
import type { Prisma } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";

export interface EmailPreferences {
  weeklyUpdateReminders: boolean;
  mondayDigest: boolean;
  /** When Atrium switched both emails off for inactivity; null unless paused that way. */
  scheduledEmailsPausedAt: Date | null;
}

export type EmailSwitches = Pick<EmailPreferences, "weeklyUpdateReminders" | "mondayDigest">;

const SELECT = { weeklyUpdateReminders: true, mondayDigest: true, scheduledEmailsPausedAt: true } as const;

/** Per-member switches for the owner/admin emails (Friday update reminder, Monday digest). */
@Injectable()
export class EmailPreferencesService {
  constructor(private prisma: PrismaService) {}

  get(memberId: string): Promise<EmailPreferences> {
    return this.prisma.member.findUniqueOrThrow({ where: { id: memberId }, select: SELECT });
  }

  update(memberId: string, changes: Partial<EmailSwitches>): Promise<EmailPreferences> {
    // Turning either email back on ends an automatic pause.
    const resumes: boolean = Object.values(changes).some((on) => on === true);
    const data: Prisma.MemberUpdateInput = resumes ? { ...changes, scheduledEmailsPausedAt: null } : changes;
    return this.prisma.member.update({ where: { id: memberId }, data, select: SELECT });
  }
}
