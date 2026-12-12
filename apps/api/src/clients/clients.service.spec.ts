import { describe, expect, it, mock, beforeEach, spyOn } from "bun:test";
import { ClientsService } from "./clients.service";
import { SessionCache } from "../auth/session-cache";
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { AuthService } from "../auth/auth.service";

interface PrismaArgs {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Mock Prisma client
// ---------------------------------------------------------------------------
const mockPrisma = {
  member: {
    findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
    count: mock(() => Promise.resolve(0)),
    delete: mock((args: PrismaArgs) => Promise.resolve({ id: args.where?.id })),
    update: mock((args: PrismaArgs) =>
      Promise.resolve({ id: args.where?.id, ...args.data }),
    ),
  },
  project: {
    findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
  },
  projectClient: {
    deleteMany: mock(() => Promise.resolve({ count: 0 })),
  },
  invitation: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
  },
  apiKey: {
    updateMany: mock(() => Promise.resolve({ count: 0 })),
  },
  mcpGrant: {
    deleteMany: mock(() => Promise.resolve({ count: 0 })),
  },
  $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
};

const mockContactSync = {
  detachMember: mock(() => Promise.resolve()),
  syncRoleChange: mock((): Promise<void> => Promise.resolve()),
};

const mockAuthService = {
  generateResetLink: mock(() =>
    Promise.resolve({
      url: "https://api.test/api/auth/reset-password/abc?callbackURL=foo",
      emailSent: true,
      emailViaOrgConfig: true,
    }),
  ),
};

const mockMail = {
  canSendAuthEmail: mock((_to: string, _userId?: string): Promise<boolean> => Promise.resolve(false)),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeMember(overrides: Partial<{
  id: string;
  userId: string;
  organizationId: string;
  role: string;
}> = {}) {
  return {
    id: "member-1",
    userId: "user-target",
    organizationId: "org-1",
    role: "member",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------
describe("ClientsService", () => {
  let service: ClientsService;
  let sessionCache: SessionCache;

  beforeEach(() => {
    sessionCache = new SessionCache();
    service = new ClientsService(
      mockPrisma as unknown as PrismaService,
      mockAuthService as unknown as AuthService,
      mockContactSync as never,
      {} as never,
      mockMail as never,
      sessionCache,
    );
    mockContactSync.detachMember.mockClear();
    mockContactSync.syncRoleChange.mockClear();
    mockContactSync.syncRoleChange.mockImplementation(() => Promise.resolve());
    mockPrisma.member.findFirst.mockClear();
    mockPrisma.member.count.mockClear();
    mockPrisma.member.delete.mockClear();
    mockPrisma.member.update.mockClear();
    mockPrisma.project.findMany.mockClear();
    mockPrisma.projectClient.deleteMany.mockClear();
    mockPrisma.$transaction.mockClear();
    mockAuthService.generateResetLink.mockClear();
    mockPrisma.invitation.findFirst.mockReset();
    mockPrisma.invitation.findFirst.mockImplementation(() => Promise.resolve(null));
    mockMail.canSendAuthEmail.mockReset();
    mockMail.canSendAuthEmail.mockImplementation(() => Promise.resolve(false));
  });

  // -------------------------------------------------------------------------
  // removeMember
  // -------------------------------------------------------------------------
  describe("removeMember", () => {
    it("throws NotFoundException when member does not exist", async () => {
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.removeMember("nonexistent-member", "org-1", "user-requester", "owner");
        expect(true).toBe(false); // must not reach
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
        expect((e as NotFoundException).message).toBe("Member not found");
      }
    });

    it("throws BadRequestException when requesting user tries to remove themselves", async () => {
      const member = makeMember({ id: "member-1", userId: "user-self", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));

      try {
        // requestingUserId matches member.userId
        await service.removeMember("member-1", "org-1", "user-self", "owner");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Cannot remove yourself");
      }
    });

    it("throws BadRequestException when an admin tries to remove an owner", async () => {
      const ownerMember = makeMember({ id: "member-owner", userId: "user-owner", role: "owner" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(ownerMember));

      try {
        await service.removeMember("member-owner", "org-1", "user-admin", "admin");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Only owners can remove other owners");
      }
    });

    it("allows an owner to remove another owner", async () => {
      const ownerMember = makeMember({ id: "member-owner2", userId: "user-owner2", role: "owner" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(ownerMember));
      mockPrisma.project.findMany.mockReturnValue(
        Promise.resolve([{ id: "proj-1" }, { id: "proj-2" }]),
      );

      // Should not throw
      await service.removeMember("member-owner2", "org-1", "user-requesting-owner", "owner");

      // Confirm the transaction was called
      expect(mockPrisma.$transaction).toHaveBeenCalled();
    });

    it("removeMember detaches the contact and keeps project links", async () => {
      const member = makeMember({ id: "member-1", userId: "user-2", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.project.findMany.mockReturnValue(Promise.resolve([{ id: "proj-1" }]));

      await service.removeMember("member-1", "org-1", "user-requester", "admin");

      expect(mockContactSync.detachMember).toHaveBeenCalledWith("org-1", "user-2");
      expect((mockPrisma as Record<string, unknown>).projectContact).toBeUndefined();
    });

    it("removeMember does not detach a contact when the member was staff", async () => {
      const member = makeMember({ id: "member-1", userId: "user-3", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.project.findMany.mockReturnValue(Promise.resolve([]));

      await service.removeMember("member-1", "org-1", "user-requester", "owner");

      expect(mockContactSync.detachMember).not.toHaveBeenCalled();
    });

    it("scopes ProjectClient deletion to only the current org's projects", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.project.findMany.mockReturnValue(
        Promise.resolve([{ id: "proj-a" }, { id: "proj-b" }]),
      );

      await service.removeMember("member-1", "org-1", "user-requester", "admin");

      // project.findMany must be called with the correct org scope
      expect(mockPrisma.project.findMany).toHaveBeenCalledWith({
        where: { organizationId: "org-1" },
        select: { id: true },
      });

      // The deleteMany must restrict to the org's project IDs — not all projects globally
      expect(mockPrisma.projectClient.deleteMany).toHaveBeenCalledWith({
        where: { userId: "user-target", projectId: { in: ["proj-a", "proj-b"] } },
      });
    });

    it("successfully removes a regular member and runs both ops in a transaction", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.project.findMany.mockReturnValue(
        Promise.resolve([{ id: "proj-1" }]),
      );

      await service.removeMember("member-1", "org-1", "user-requester", "admin");

      // Both the projectClient cleanup and member deletion must be wrapped in a transaction
      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.member.delete).toHaveBeenCalledWith({
        where: { id: "member-1" },
      });
    });

    it("clears the removed user's cached sessions and bearer tokens", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.project.findMany.mockReturnValue(Promise.resolve([]));
      const deleteUser = spyOn(sessionCache, "deleteUser");

      await service.removeMember("member-1", "org-1", "user-requester", "owner");

      expect(deleteUser).toHaveBeenCalledWith("user-target");
    });

    it("handles org with no projects (empty projectIds array)", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      // No projects in this org
      mockPrisma.project.findMany.mockReturnValue(Promise.resolve([]));

      await service.removeMember("member-1", "org-1", "user-requester", "admin");

      expect(mockPrisma.projectClient.deleteMany).toHaveBeenCalledWith({
        where: { userId: "user-target", projectId: { in: [] } },
      });
    });
  });

  // -------------------------------------------------------------------------
  // changeRole
  // -------------------------------------------------------------------------
  describe("changeRole", () => {
    it("throws NotFoundException when member does not exist", async () => {
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.changeRole("nonexistent-member", "admin", "org-1", "user-requester");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
        expect((e as NotFoundException).message).toBe("Member not found");
      }
    });

    it("throws BadRequestException when a user tries to change their own role", async () => {
      const member = makeMember({ id: "member-1", userId: "user-self", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));

      try {
        await service.changeRole("member-1", "member", "org-1", "user-self");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Cannot change your own role");
      }
    });

    it("throws BadRequestException when demoting the last owner", async () => {
      const owner = makeMember({ id: "member-owner", userId: "user-owner", role: "owner" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(owner));
      // Only one owner in the org
      mockPrisma.member.count.mockReturnValue(Promise.resolve(1));

      try {
        await service.changeRole("member-owner", "admin", "org-1", "user-requester");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Cannot demote the last owner");
      }
    });

    it("allows demoting an owner when multiple owners exist", async () => {
      const owner = makeMember({ id: "member-owner", userId: "user-owner", role: "owner" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(owner));
      // Two owners exist — safe to demote
      mockPrisma.member.count.mockReturnValue(Promise.resolve(2));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-owner", role: "admin" }),
      );

      const result = await service.changeRole("member-owner", "admin", "org-1", "user-requester");

      expect(result.role).toBe("admin");
      expect(mockPrisma.member.update).toHaveBeenCalledWith({
        where: { id: "member-owner" },
        data: { role: "admin" },
      });
    });

    it("throws BadRequestException for an invalid role value", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));

      try {
        await service.changeRole("member-1", "superuser", "org-1", "user-requester");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Invalid role");
      }
    });

    it("rejects an empty-string role", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));

      try {
        await service.changeRole("member-1", "", "org-1", "user-requester");
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        expect((e as BadRequestException).message).toBe("Invalid role");
      }
    });

    it("revokes API keys and MCP grants when demoting to member, in one transaction", async () => {
      const admin = makeMember({ id: "member-1", userId: "user-target", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(admin));
      mockPrisma.$transaction.mockClear();
      mockPrisma.apiKey.updateMany.mockClear();
      mockPrisma.mcpGrant.deleteMany.mockClear();

      await service.changeRole("member-1", "member", "org-1", "user-requester");

      expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
      expect(mockPrisma.apiKey.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.mcpGrant.deleteMany).toHaveBeenCalledWith({
        where: { memberId: "member-1" },
      });
    });

    it("clears the user's cached sessions and bearer tokens on a role change", async () => {
      const admin = makeMember({ id: "member-1", userId: "user-target", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(admin));
      const deleteUser = spyOn(sessionCache, "deleteUser");

      await service.changeRole("member-1", "member", "org-1", "user-requester");

      expect(deleteUser).toHaveBeenCalledWith("user-target");
    });

    it("keeps API keys and MCP grants when the new role can still use them", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.apiKey.updateMany.mockClear();
      mockPrisma.mcpGrant.deleteMany.mockClear();

      await service.changeRole("member-1", "admin", "org-1", "user-requester");

      expect(mockPrisma.apiKey.updateMany).not.toHaveBeenCalled();
      expect(mockPrisma.mcpGrant.deleteMany).not.toHaveBeenCalled();
    });

    it("successfully promotes a member to admin", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-1", role: "admin" }),
      );

      const result = await service.changeRole("member-1", "admin", "org-1", "user-requester");

      expect(result.role).toBe("admin");
      expect(mockPrisma.member.update).toHaveBeenCalledWith({
        where: { id: "member-1" },
        data: { role: "admin" },
      });
    });

    it("successfully promotes a member to owner", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-1", role: "owner" }),
      );

      const result = await service.changeRole("member-1", "owner", "org-1", "user-requester");

      expect(result.role).toBe("owner");
    });

    it("syncs the contact for a promotion to staff", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(Promise.resolve({ id: "member-1", role: "admin" }));

      await service.changeRole("member-1", "admin", "org-1", "user-requester");

      expect(mockContactSync.syncRoleChange).toHaveBeenCalledWith("org-1", "user-target", "member", "admin");
    });

    it("syncs the contact for a demotion to member", async () => {
      const admin = makeMember({ id: "member-1", userId: "user-target", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(admin));

      await service.changeRole("member-1", "member", "org-1", "user-requester");

      expect(mockContactSync.syncRoleChange).toHaveBeenCalledWith("org-1", "user-target", "admin", "member");
    });

    it("still returns the updated member when the contact sync fails", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(Promise.resolve({ id: "member-1", role: "owner" }));
      mockContactSync.syncRoleChange.mockImplementation(() => Promise.reject(new Error("db down")));

      const result = await service.changeRole("member-1", "owner", "org-1", "user-requester");

      expect(result.role).toBe("owner");
    });

    it("does not check owner count when the target member is not an owner", async () => {
      const member = makeMember({ id: "member-1", userId: "user-target", role: "member" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-1", role: "admin" }),
      );

      await service.changeRole("member-1", "admin", "org-1", "user-requester");

      // count should NOT have been called — only needed when demoting an owner
      expect(mockPrisma.member.count).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // setMemberRate
  // -------------------------------------------------------------------------
  describe("setMemberRate", () => {
    it("updates member.hourlyRateCents when called by an owner", async () => {
      const member = makeMember({ id: "member-admin", userId: "user-admin", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-admin", hourlyRateCents: 7500 }),
      );

      const result = await service.setMemberRate(
        "member-admin",
        "org-1",
        "user-owner",
        "owner",
        7500,
      );

      expect(result.hourlyRateCents).toBe(7500);
      expect(mockPrisma.member.update).toHaveBeenCalledWith({
        where: { id: "member-admin" },
        data: { hourlyRateCents: 7500 },
      });
    });

    it("rejects non-owner callers with ForbiddenException", async () => {
      try {
        await service.setMemberRate(
          "member-admin",
          "org-1",
          "user-other-admin",
          "admin",
          7500,
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(ForbiddenException);
      }
      // Must short-circuit before any DB lookup
      expect(mockPrisma.member.findFirst).not.toHaveBeenCalled();
      expect(mockPrisma.member.update).not.toHaveBeenCalled();
    });

    it("throws NotFoundException when member does not exist", async () => {
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(null));

      try {
        await service.setMemberRate(
          "missing-member",
          "org-1",
          "user-owner",
          "owner",
          5000,
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
      }
      expect(mockPrisma.member.update).not.toHaveBeenCalled();
    });

    it("clears the rate when null is passed", async () => {
      const member = makeMember({ id: "member-admin", userId: "user-admin", role: "admin" });
      mockPrisma.member.findFirst.mockReturnValue(Promise.resolve(member));
      mockPrisma.member.update.mockReturnValue(
        Promise.resolve({ id: "member-admin", hourlyRateCents: null }),
      );

      await service.setMemberRate("member-admin", "org-1", "user-owner", "owner", null);

      expect(mockPrisma.member.update).toHaveBeenCalledWith({
        where: { id: "member-admin" },
        data: { hourlyRateCents: null },
      });
    });
  });

  // -------------------------------------------------------------------------
  // generateResetLink
  // -------------------------------------------------------------------------
  describe("generateResetLink", () => {
    function memberWithUser(overrides: Partial<{ id: string; userId: string; role: string }> = {}) {
      const m = makeMember(overrides);
      return { ...m, user: { id: m.userId, email: `${m.userId}@test.com` } };
    }

    /** The member looked up by id in this org, and their membership elsewhere (none by default). */
    function givenMember(target: unknown, elsewhere: unknown = null): void {
      const findFirst = mockPrisma.member.findFirst as unknown as {
        mockImplementation: (fn: (args: { where: { id?: string } }) => Promise<unknown>) => void;
      };
      findFirst.mockImplementation((args: { where: { id?: string } }) =>
        Promise.resolve(args.where.id ? target : elsewhere),
      );
    }

    it("throws NotFoundException when the member does not exist", async () => {
      givenMember(null);

      try {
        await service.generateResetLink(
          "missing-member",
          "org-1",
          "user-admin",
          "admin",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(NotFoundException);
      }
    });

    it("throws BadRequestException when caller targets themselves", async () => {
      const selfMember = memberWithUser({
        id: "member-self",
        userId: "user-self",
        role: "admin",
      });
      givenMember(selfMember);

      try {
        await service.generateResetLink(
          "member-self",
          "org-1",
          "user-self",
          "admin",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
      }
      expect(mockAuthService.generateResetLink).not.toHaveBeenCalled();
    });

    it("throws ForbiddenException when admin tries to reset an owner", async () => {
      const ownerMember = memberWithUser({
        id: "member-owner",
        userId: "user-owner",
        role: "owner",
      });
      givenMember(ownerMember);

      try {
        await service.generateResetLink(
          "member-owner",
          "org-1",
          "user-admin",
          "admin",
        );
        expect(true).toBe(false);
      } catch (e) {
        expect(e).toBeInstanceOf(ForbiddenException);
      }
      expect(mockAuthService.generateResetLink).not.toHaveBeenCalled();
    });

    it("allows owner to reset another owner", async () => {
      const otherOwner = memberWithUser({
        id: "member-owner-2",
        userId: "user-owner-2",
        role: "owner",
      });
      givenMember(otherOwner);

      const result = await service.generateResetLink(
        "member-owner-2",
        "org-1",
        "user-owner-1",
        "owner",
      );

      expect(result.email).toBe("user-owner-2@test.com");
      expect(mockAuthService.generateResetLink).toHaveBeenCalledWith(
        "user-owner-2@test.com",
        "org-1",
      );
    });

    it("returns the URL for the admin to share when the reset email may not be sent", async () => {
      givenMember(memberWithUser({ id: "member-1", userId: "user-target", role: "member" }));
      mockAuthService.generateResetLink.mockReturnValueOnce(
        Promise.resolve({
          url: "https://api.test/api/auth/reset-password/xyz",
          emailSent: false,
          emailViaOrgConfig: false,
        }),
      );

      const result = await service.generateResetLink("member-1", "org-1", "user-admin", "admin");

      expect(result).toEqual({
        emailed: false,
        email: "user-target@test.com",
        url: "https://api.test/api/auth/reset-password/xyz",
      });
      expect(mockMail.canSendAuthEmail).toHaveBeenCalledWith("user-target@test.com", "user-target");
      expect(mockAuthService.generateResetLink).toHaveBeenCalledWith("user-target@test.com", "org-1");
    });

    it("emails the link and never returns it when the workspace can send email", async () => {
      givenMember(memberWithUser({ id: "member-1", userId: "user-target", role: "member" }));
      mockMail.canSendAuthEmail.mockImplementation(() => Promise.resolve(true));

      const result = await service.generateResetLink("member-1", "org-1", "user-admin", "admin");

      expect(result).toEqual({ emailed: true, email: "user-target@test.com" });
      expect(JSON.stringify(result)).not.toContain("reset-password");
    });

    it("says so when the email could not be sent, still without the link", async () => {
      givenMember(memberWithUser({ id: "member-1", userId: "user-target", role: "member" }));
      mockMail.canSendAuthEmail.mockImplementation(() => Promise.resolve(true));
      mockAuthService.generateResetLink.mockReturnValueOnce(
        Promise.resolve({
          url: "https://api.test/api/auth/reset-password/xyz",
          emailSent: false,
          emailViaOrgConfig: true,
        }),
      );

      await expect(
        service.generateResetLink("member-1", "org-1", "user-admin", "admin"),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it("refuses when the person has an open invitation to another workspace", async () => {
      givenMember(memberWithUser({ id: "member-1", userId: "user-target", role: "member" }));
      mockPrisma.invitation.findFirst.mockImplementation(() => Promise.resolve({ id: "inv-elsewhere" }));

      await expect(
        service.generateResetLink("member-1", "org-1", "user-admin", "admin"),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockAuthService.generateResetLink).not.toHaveBeenCalled();
      const [args] = mockPrisma.invitation.findFirst.mock.calls[0] as unknown as [
        { where: { email: unknown; organizationId: unknown; status: string } },
      ];
      expect(args.where.email).toEqual({ equals: "user-target@test.com", mode: "insensitive" });
      expect(args.where.organizationId).toEqual({ not: "org-1" });
      expect(args.where.status).toBe("pending");
    });

    it("scopes member lookup to the caller's org", async () => {
      const member = memberWithUser({
        id: "member-1",
        userId: "user-target",
        role: "member",
      });
      givenMember(member);

      await service.generateResetLink("member-1", "org-1", "user-admin", "admin");

      expect(mockPrisma.member.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "member-1", organizationId: "org-1" },
        }),
      );
    });

    it("refuses when the member also belongs to another workspace", async () => {
      const member = memberWithUser({ id: "member-1", userId: "user-target", role: "member" });
      givenMember(member, { id: "member-elsewhere" });

      await expect(
        service.generateResetLink("member-1", "org-1", "user-admin", "admin"),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(mockAuthService.generateResetLink).not.toHaveBeenCalled();
      expect(mockPrisma.member.findFirst).toHaveBeenCalledWith({
        where: { userId: "user-target", organizationId: { not: "org-1" } },
        select: { id: true },
      });
    });
  });
});
