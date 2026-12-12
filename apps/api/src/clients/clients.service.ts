import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import type { Member } from "@atrium/database";
import { ContactSyncService } from "../contact-sync/contact-sync.service";
import { ContactsService } from "../contacts/contacts.service";
import type { PortalProfile } from "../contacts/contacts.service";
import { PrismaService } from "../prisma/prisma.service";
import { AuthService } from "../auth/auth.service";
import { OTHER_WORKSPACE_MESSAGE, tiedToOtherWorkspace } from "../auth/admin-reset";
import { MailService } from "../mail/mail.service";
import { SessionCache } from "../auth/session-cache";
import { UpdateClientProfileDto } from "./client-profile.dto";
import type { MemberKind } from "./clients.dto";
import { MCP_ACTOR_ROLES, paginatedResponse, revokeMemberCredentials } from "../common";

/**
 * An admin's "Send password reset link". When this workspace can send email
 * the link goes only to the person; the admin sees it only when nothing could
 * deliver it (self-hosted without email).
 */
export type AdminResetResult = { emailed: true; email: string } | { emailed: false; email: string; url: string };

@Injectable()
export class ClientsService {
  private readonly logger = new Logger(ClientsService.name);

  constructor(
    private prisma: PrismaService,
    private authService: AuthService,
    private contactSync: ContactSyncService,
    private contacts: ContactsService,
    private mail: MailService,
    // Defaulted so specs that build the service by hand need not pass one.
    private sessionCache: SessionCache = new SessionCache(),
  ) {}

  async generateResetLink(
    memberId: string,
    orgId: string,
    requestingUserId: string,
    requestingRole: string,
  ): Promise<AdminResetResult> {
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
      include: { user: { select: { id: true, email: true } } },
    });
    if (!member) throw new NotFoundException("Member not found");
    if (member.userId === requestingUserId) {
      throw new BadRequestException(
        "Cannot reset your own password — use forgot-password instead",
      );
    }
    if (member.role === "owner" && requestingRole !== "owner") {
      throw new ForbiddenException("Only owners can reset another owner");
    }
    // The password is account-wide: resetting it from here would hand this
    // workspace's admin a way into every other workspace the person is in, or
    // is about to join. Checked again when the link is used (see admin-reset.ts).
    if (await tiedToOtherWorkspace(this.prisma, member.user, orgId)) {
      throw new ConflictException(OTHER_WORKSPACE_MESSAGE);
    }

    const email: string = member.user.email;
    // The reset email may only go where MailService.authEmailSender allows; when it
    // can't, the admin gets the link to pass on (safe here: the person is tied to
    // no other workspace, checked above).
    const canEmail: boolean = await this.mail.canSendAuthEmail(email, member.user.id);
    const { url, emailSent } = await this.authService.generateResetLink(email, orgId);
    if (!canEmail) return { emailed: false, email, url };
    if (!emailSent) {
      throw new ServiceUnavailableException(
        "The reset email couldn't be sent. Check your workspace's email settings and try again.",
      );
    }
    return { emailed: true, email };
  }

  async removeMember(
    memberId: string,
    orgId: string,
    requestingUserId: string,
    requestingRole: string,
  ) {
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
    });
    if (!member) throw new NotFoundException("Member not found");
    if (member.userId === requestingUserId) {
      throw new BadRequestException("Cannot remove yourself");
    }
    if (member.role === "owner" && requestingRole !== "owner") {
      throw new BadRequestException("Only owners can remove other owners");
    }

    // Scope ProjectClient deletion to this org's projects only
    const orgProjectIds = await this.prisma.project.findMany({
      where: { organizationId: orgId },
      select: { id: true },
    });
    const projectIds = orgProjectIds.map((p) => p.id);

    await this.prisma.$transaction([
      this.prisma.projectClient.deleteMany({
        where: { userId: member.userId, projectId: { in: projectIds } },
      }),
      this.prisma.member.delete({ where: { id: memberId } }),
    ]);
    // Cached sessions, API keys and OAuth tokens still carry the membership.
    this.sessionCache.deleteUser(member.userId);

    if (member.role === "member") {
      try {
        await this.contactSync.detachMember(orgId, member.userId);
      } catch (err) {
        Sentry.captureException(err);
        this.logger.error("Failed to detach contact after member removal", err);
      }
    }
  }

  async changeRole(
    memberId: string,
    newRole: string,
    orgId: string,
    requestingUserId: string,
  ) {
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
    });
    if (!member) throw new NotFoundException("Member not found");
    if (member.userId === requestingUserId) {
      throw new BadRequestException("Cannot change your own role");
    }
    if (member.role === "owner") {
      const ownerCount = await this.prisma.member.count({
        where: { organizationId: orgId, role: "owner" },
      });
      if (ownerCount <= 1) {
        throw new BadRequestException("Cannot demote the last owner");
      }
    }
    const validRoles = ["owner", "admin", "member"];
    if (!validRoles.includes(newRole)) {
      throw new BadRequestException("Invalid role");
    }
    let updated: Member;
    if (MCP_ACTOR_ROLES.includes(newRole)) {
      updated = await this.prisma.member.update({
        where: { id: memberId },
        data: { role: newRole },
      });
    } else {
      [updated] = await this.prisma.$transaction([
        this.prisma.member.update({
          where: { id: memberId },
          data: { role: newRole },
        }),
        ...revokeMemberCredentials(this.prisma, memberId),
      ]);
    }
    // Cached sessions carry the old role, and cached bearer entries the revoked keys and grants.
    this.sessionCache.deleteUser(member.userId);

    try {
      await this.contactSync.syncRoleChange(orgId, member.userId, member.role, newRole);
    } catch (err) {
      Sentry.captureException(err);
      this.logger.error("Failed to sync contact after role change", err);
    }
    return updated;
  }

  async setMemberRate(
    memberId: string,
    orgId: string,
    actorUserId: string,
    actorRole: string,
    rate: number | null,
  ) {
    if (actorRole !== "owner") {
      throw new ForbiddenException("Only owners can set member rates");
    }
    const member = await this.prisma.member.findFirst({
      where: { id: memberId, organizationId: orgId },
    });
    if (!member) throw new NotFoundException("Member not found");
    return this.prisma.member.update({
      where: { id: memberId },
      data: { hourlyRateCents: rate },
    });
  }

  async list(orgId: string, page = 1, limit = 20, search?: string, kind?: MemberKind) {
    const where = {
      organizationId: orgId,
      ...(kind === "staff" ? { role: { not: "member" } } : kind === "client" ? { role: "member" } : {}),
      ...(search
        ? {
            user: {
              OR: [
                { name: { contains: search, mode: "insensitive" as const } },
                { email: { contains: search, mode: "insensitive" as const } },
              ],
            },
          }
        : {}),
    };
    const [data, total] = await Promise.all([
      this.prisma.member.findMany({
        where,
        select: {
          id: true,
          userId: true,
          role: true,
          createdAt: true,
          hourlyRateCents: true,
          lastSeenAt: true,
          user: {
            select: { id: true, name: true, email: true, twoFactorEnabled: true, _count: { select: { passkeys: true } } },
          },
          // Staff tags; a client's tags live on their contact (below).
          labels: { select: { label: { select: { id: true, name: true, color: true } } } },
        },
        orderBy: { createdAt: "asc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.member.count({ where }),
    ]);

    // A client's tags and profile live on their contact; tags keep the staff `labels: { label }[]` shape.
    const clientUserIds: string[] = data.filter((m) => m.role === "member").map((m) => m.userId);
    const contacts = await this.prisma.contact.findMany({
      where: { organizationId: orgId, userId: { in: clientUserIds } },
      select: {
        id: true,
        userId: true,
        phone: true,
        address: true,
        website: true,
        description: true,
        company: { select: { name: true } },
        labels: { select: { label: { select: { id: true, name: true, color: true } } } },
      },
    });
    const byUser = new Map(contacts.map((c) => [c.userId, c]));

    const enriched = data.map((m) => {
      const contact = m.role === "member" ? byUser.get(m.userId) : undefined;
      // "Has 2FA" for the team page means any second factor: authenticator app or passkey.
      const { _count, ...user } = m.user;
      return {
        ...m,
        user: { ...user, twoFactorEnabled: user.twoFactorEnabled || _count.passkeys > 0, passkeyCount: _count.passkeys },
        labels: m.role === "member" ? (contact?.labels ?? []) : m.labels,
        contactId: contact?.id ?? null,
        profile: contact
          ? {
              company: contact.company?.name ?? null,
              phone: contact.phone ?? null,
              address: contact.address || null,
              website: contact.website || null,
              description: contact.description || null,
            }
          : null,
      };
    });
    return paginatedResponse(enriched, total, page, limit);
  }

  async findMember(userId: string, orgId: string) {
    const member = await this.prisma.member.findFirst({
      where: { userId, organizationId: orgId },
      select: {
        id: true, userId: true, role: true, createdAt: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    if (!member) throw new NotFoundException("Client not found");
    return member;
  }

  /**
   * A portal client's profile is their contact (created if missing). Staff have no contact, so
   * they get an empty profile.
   */
  async getProfile(userId: string, orgId: string): Promise<PortalProfile> {
    const contact = await this.contactSync.ensureForMember(orgId, userId);
    if (!contact) return { company: null, phone: null, address: null, website: null, description: null };
    return this.contacts.portalProfile(contact.id, orgId);
  }

  async updateProfile(userId: string, orgId: string, dto: UpdateClientProfileDto): Promise<PortalProfile> {
    const contact = await this.contactSync.ensureForMember(orgId, userId);
    if (contact) return this.contacts.updatePortalProfile(contact.id, dto, orgId);
    const member = await this.prisma.member.findFirst({
      where: { organizationId: orgId, userId },
      select: { role: true },
    });
    if (member?.role !== "member") throw new ForbiddenException("Only portal clients have a profile");
    // A client whose email matches a contact linked to someone else: not their fault.
    this.logger.warn(`No contact for portal client ${userId} in organization ${orgId}; profile not saved`);
    throw new ForbiddenException("Your profile can't be loaded right now");
  }
}
