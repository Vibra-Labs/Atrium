import { describe, expect, it, mock, beforeEach, afterEach, spyOn } from "bun:test";
import "../common/testing/mock-email";
import {
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { createHmac } from "node:crypto";
import { APIError } from "better-auth/api";
import { AuthService } from "./auth.service";
import type { ConfigService } from "@nestjs/config";
import type { PrismaService } from "../prisma/prisma.service";
import type { MailService } from "../mail/mail.service";
import type { BillingService } from "../billing/billing.service";
import { inviteEmailToken } from "../clients/invitations";
import { SessionCache } from "./session-cache";

// Mutable so individual tests can flip the deploy between open and locked down.
let allowSignups: string | undefined;
let webUrl: string = "http://localhost:3000";

const mockConfig = {
  get: mock((key: string, fallback?: string) => {
    if (key === "WEB_URL") return webUrl;
    if (key === "API_URL") return "http://localhost:3001";
    if (key === "ALLOW_SIGNUPS") return allowSignups;
    return fallback;
  }),
  getOrThrow: mock((key: string) => {
    if (key === "BETTER_AUTH_SECRET") return "x".repeat(32);
    throw new Error(`Missing ${key}`);
  }),
};

const mockPrisma = {
  member: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
    findMany: mock((): Promise<unknown[]> => Promise.resolve([])),
  },
  projectClient: {
    count: mock((_args: unknown): Promise<unknown> => Promise.resolve(0)),
  },
  user: {
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
  },
  invitation: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
    findMany: mock((_args: unknown): Promise<unknown[]> => Promise.resolve([])),
  },
  contact: {
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
  },
  organization: {
    findUnique: mock((): Promise<unknown> => Promise.resolve(null)),
  },
  verification: {
    create: mock((_args: unknown): Promise<unknown> => Promise.resolve({})),
    count: mock((_args: unknown): Promise<number> => Promise.resolve(1)),
    findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
    update: mock((): Promise<unknown> => Promise.resolve({})),
  },
};

const mockMail = {
  send: mock((_args: unknown): Promise<unknown> => Promise.resolve()),
  sendAuthEmail: mock((_to: string, _subject: string, _html: string): Promise<unknown> =>
    Promise.resolve({ sent: true, viaOrgConfig: false }),
  ),
  authEmailChannel: mock((): Promise<{ organizationId?: string } | null> => Promise.resolve(null)),
};
const mockBilling = {
  initializeFreePlan: mock((): Promise<unknown> => Promise.resolve()),
  assertPlanLimit: mock((): Promise<void> => Promise.resolve()),
  hasFeature: mock((): Promise<boolean> => Promise.resolve(true)),
};

function makeService(): AuthService {
  return new AuthService(
    mockConfig as unknown as ConfigService,
    mockPrisma as unknown as PrismaService,
    mockMail as unknown as MailService,
    mockBilling as unknown as BillingService,
    {} as never,
    {} as never,
    {} as never,
  );
}

describe("AuthService step-up failures", () => {
  type WithFailures = { recordStepUpFailure: (sessionId: string) => Promise<number> };

  it("records every wrong code as its own row, so codes sent together can't overwrite each other", async () => {
    mockPrisma.verification.create.mockClear();
    mockPrisma.verification.update.mockClear();
    mockPrisma.verification.count.mockImplementation(() => Promise.resolve(3));
    const service = makeService() as unknown as WithFailures;

    expect(await service.recordStepUpFailure("sess-1")).toBe(3);
    const [args] = mockPrisma.verification.create.mock.calls[0] as unknown as [{ data: { identifier: string } }];
    expect(args.data.identifier).toBe("two-factor-step-up:sess-1");
    expect(mockPrisma.verification.update).not.toHaveBeenCalled();
    const [countArgs] = mockPrisma.verification.count.mock.calls.at(-1) as unknown as [
      { where: { identifier: string; expiresAt: { gt: Date } } },
    ];
    expect(countArgs.where.identifier).toBe("two-factor-step-up:sess-1");
    expect(countArgs.where.expiresAt.gt).toBeInstanceOf(Date);
  });
});

describe("AuthService", () => {
  let service: AuthService;

  beforeEach(() => {
    service = makeService();
    mockPrisma.member.findFirst.mockClear();
    mockPrisma.member.findMany.mockClear();
    mockPrisma.projectClient.count.mockClear();
    mockPrisma.user.findUnique.mockClear();
    mockPrisma.invitation.findFirst.mockClear();
    mockPrisma.invitation.findUnique.mockReset();
    mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(null));
    mockPrisma.user.findFirst.mockReset();
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve(null));
    mockPrisma.contact.findFirst.mockReset();
    mockPrisma.contact.findFirst.mockImplementation(() => Promise.resolve(null));
    mockPrisma.organization.findUnique.mockReset();
    mockPrisma.organization.findUnique.mockImplementation(() => Promise.resolve(null));
    mockPrisma.member.findFirst.mockImplementation(() => Promise.resolve(null));
    mockBilling.hasFeature.mockReset();
    mockBilling.hasFeature.mockImplementation(() => Promise.resolve(true));
    mockMail.send.mockClear();
    mockMail.sendAuthEmail.mockClear();
    mockConfig.get.mockClear();
    allowSignups = undefined;
  });

  describe("maySignUp", () => {
    it("allows anyone when ALLOW_SIGNUPS is unset", async () => {
      expect(await service.maySignUp("stranger@example.com")).toBe(true);
      expect(mockPrisma.invitation.findFirst).not.toHaveBeenCalled();
    });

    it("refuses a demo address even when signups are wide open", async () => {
      // Demo mode signs visitors in to a @demo.invalid address with no
      // password, and DemoGuard only fences the workspace whose slug is the
      // configured one. So an account registered at owner@demo.invalid before
      // the seed ran would receive every demo visitor into a workspace the
      // guard does not fence and the reset never restores.
      allowSignups = "true";

      expect(await service.maySignUp("owner@demo.invalid")).toBe(false);
      expect(await service.maySignUp("anything@demo.invalid")).toBe(false);
      expect(mockPrisma.invitation.findFirst).not.toHaveBeenCalled();
    });

    it("refuses a demo address whatever its case or padding", async () => {
      expect(await service.maySignUp("Owner@Demo.Invalid")).toBe(false);
      expect(await service.maySignUp("  owner@demo.invalid  ")).toBe(false);
    });

    it("still allows an address that merely resembles the demo domain", async () => {
      // Only the exact tail is reserved. These are real deliverable mailboxes
      // and refusing them would lock out legitimate users.
      expect(await service.maySignUp("owner@demo.invalid.com")).toBe(true);
      expect(await service.maySignUp("owner@sub.demo.invalid")).toBe(true);
      expect(await service.maySignUp("owner@notdemo.invalid")).toBe(true);
    });

    it("allows anyone when ALLOW_SIGNUPS is explicitly true", async () => {
      allowSignups = "true";

      expect(await service.maySignUp("stranger@example.com")).toBe(true);
      expect(mockPrisma.invitation.findFirst).not.toHaveBeenCalled();
    });

    it("refuses an uninvited stranger when signups are disabled", async () => {
      allowSignups = "false";
      mockPrisma.invitation.findFirst.mockReturnValueOnce(
        Promise.resolve(null),
      );

      expect(await service.maySignUp("stranger@example.com")).toBe(false);
    });

    it("allows an invited client through even when signups are disabled", async () => {
      allowSignups = "false";
      mockPrisma.invitation.findFirst.mockReturnValueOnce(
        Promise.resolve({ id: "inv-1" }),
      );

      expect(await service.maySignUp("client@acme.com")).toBe(true);
    });

    it("only counts invitations that are pending and unexpired", async () => {
      allowSignups = "false";
      mockPrisma.invitation.findFirst.mockReturnValueOnce(
        Promise.resolve(null),
      );

      await service.maySignUp("client@acme.com");

      const call = mockPrisma.invitation.findFirst.mock.calls[0][0] as {
        where: {
          email: { equals: string; mode: string };
          status: string;
          expiresAt: { gt: Date };
        };
      };
      expect(call.where.status).toBe("pending");
      expect(call.where.expiresAt.gt).toBeInstanceOf(Date);
    });

    it("matches the invitation email case-insensitively", async () => {
      allowSignups = "false";
      mockPrisma.invitation.findFirst.mockReturnValueOnce(
        Promise.resolve({ id: "inv-1" }),
      );

      expect(await service.maySignUp("Client@Acme.com")).toBe(true);

      const call = mockPrisma.invitation.findFirst.mock.calls[0][0] as {
        where: { email: { equals: string; mode: string } };
      };
      expect(call.where.email.mode).toBe("insensitive");
    });

    it("fails closed when the invitation lookup errors", async () => {
      allowSignups = "false";
      mockPrisma.invitation.findFirst.mockReturnValueOnce(
        Promise.reject(new Error("db down")),
      );

      expect(await service.maySignUp("client@acme.com")).toBe(false);
    });
  });

  describe("getPreferredActiveOrgForUserId", () => {
    it("prefers an owner/admin membership over a client one", async () => {
      mockPrisma.member.findFirst.mockReturnValueOnce(
        Promise.resolve({ organizationId: "org-i-run" }),
      );

      expect(await service.getPreferredActiveOrgForUserId("u1")).toBe(
        "org-i-run",
      );
      const where = mockPrisma.member.findFirst.mock.calls[0][0] as {
        where: { role: { in: string[] } };
      };
      expect(where.where.role.in).toEqual(["owner", "admin"]);
    });

    it("falls back to any membership when the user runs nothing", async () => {
      mockPrisma.member.findFirst
        .mockReturnValueOnce(Promise.resolve(null))
        .mockReturnValueOnce(Promise.resolve({ organizationId: "org-client" }));

      expect(await service.getPreferredActiveOrgForUserId("u1")).toBe(
        "org-client",
      );
    });

    it("returns undefined for a user with no memberships", async () => {
      mockPrisma.member.findFirst
        .mockReturnValueOnce(Promise.resolve(null))
        .mockReturnValueOnce(Promise.resolve(null));

      expect(await service.getPreferredActiveOrgForUserId("u1")).toBeUndefined();
    });

    it("returns undefined rather than throwing on a DB error", async () => {
      mockPrisma.member.findFirst.mockReturnValueOnce(
        Promise.reject(new Error("boom")),
      );

      expect(await service.getPreferredActiveOrgForUserId("u1")).toBeUndefined();
    });
  });

  describe("generateResetLink", () => {
    it("returns the URL and emailSent captured from the sendResetPassword callback context", async () => {
      const expectedUrl =
        "http://localhost:3001/api/auth/reset-password/token-abc?callbackURL=http%3A%2F%2Flocalhost%3A3000%2Freset-password";

      const requestPasswordReset = mock(async (_args: unknown) => {
        const store = (
          service as unknown as {
            adminResetStorage: {
              getStore: () => {
                capturedUrl: string | null;
                emailSent: boolean;
              } | undefined;
            };
          }
        ).adminResetStorage.getStore();
        if (store) {
          store.capturedUrl = expectedUrl;
          store.emailSent = true;
        }
      });
      (service.auth as unknown as {
        api: { requestPasswordReset: typeof requestPasswordReset };
      }).api.requestPasswordReset = requestPasswordReset;

      const result = await service.generateResetLink("alice@example.com", "org-1");

      expect(result).toEqual({
        url: expectedUrl,
        emailSent: true,
      });
      expect(requestPasswordReset).toHaveBeenCalledTimes(1);
      const callArg = requestPasswordReset.mock.calls[0][0] as {
        body: { email: string; redirectTo: string };
      };
      expect(callArg.body.email).toBe("alice@example.com");
      expect(callArg.body.redirectTo).toBe("http://localhost:3000/reset-password");
    });

    it("returns emailSent=false when no provider sent the email", async () => {
      const requestPasswordReset = mock(async (_args: unknown) => {
        const store = (
          service as unknown as {
            adminResetStorage: {
              getStore: () => {
                capturedUrl: string | null;
                emailSent: boolean;
              } | undefined;
            };
          }
        ).adminResetStorage.getStore();
        if (store) {
          store.capturedUrl = "https://example.test/reset/abc";
          // emailSent stays false
        }
      });
      (service.auth as unknown as {
        api: { requestPasswordReset: typeof requestPasswordReset };
      }).api.requestPasswordReset = requestPasswordReset;

      const result = await service.generateResetLink("alice@example.com", "org-1");

      expect(result.emailSent).toBe(false);
    });

    it("throws InternalServerErrorException when no URL was captured", async () => {
      (service.auth as unknown as {
        api: { requestPasswordReset: () => Promise<void> };
      }).api.requestPasswordReset = mock(async () => {
        // intentionally do not populate the ALS context
      });

      await expect(service.generateResetLink("ghost@example.com", "org-1")).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
    });

  });

  describe("organization creation gate", () => {
    function makeServiceWith(allowSignups: string | undefined): AuthService {
      const config = {
        get: mock((key: string, fallback?: string) => {
          if (key === "WEB_URL") return "http://localhost:3000";
          if (key === "API_URL") return "http://localhost:3001";
          if (key === "ALLOW_SIGNUPS") return allowSignups;
          return fallback;
        }),
        getOrThrow: mock((key: string) => {
          if (key === "BETTER_AUTH_SECRET") return "x".repeat(32);
          throw new Error(`Missing ${key}`);
        }),
      };
      return new AuthService(
        config as unknown as ConfigService,
        mockPrisma as unknown as PrismaService,
        mockMail as unknown as MailService,
        mockBilling as unknown as BillingService,
        {} as never,
        {} as never,
        {} as never,
      );
    }

    function orgCreateOption(service: AuthService): unknown {
      interface OrgPlugin {
        id: string;
        options?: { allowUserToCreateOrganization?: unknown };
      }
      interface AuthWithOptions {
        options: { plugins: OrgPlugin[] };
      }
      const plugins = (service.auth as unknown as AuthWithOptions).options.plugins;
      return plugins.find((p) => p.id === "organization")?.options
        ?.allowUserToCreateOrganization;
    }

    function gate(
      service: AuthService,
    ): (user: { id: string }) => Promise<boolean> {
      return orgCreateOption(service) as (user: {
        id: string;
      }) => Promise<boolean>;
    }

    it("blocks org creation when ALLOW_SIGNUPS is 'false' without querying", async () => {
      // No fixture queued on purpose: the gate must short-circuit before any
      // DB access. (A queued-but-unconsumed once-value would also survive
      // mockClear and shift every later test's fixture by one.)
      expect(await gate(makeServiceWith("false"))({ id: "u1" })).toBe(false);
      expect(mockPrisma.member.findMany).not.toHaveBeenCalled();
    });

    it("lets an owner create another org", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(
        Promise.resolve([{ role: "owner" }]),
      );

      expect(await gate(makeServiceWith(undefined))({ id: "owner-1" })).toBe(
        true,
      );
    });

    it("lets an admin create an org", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(
        Promise.resolve([{ role: "admin" }]),
      );

      expect(await gate(makeServiceWith(undefined))({ id: "admin-1" })).toBe(
        true,
      );
    });

    it("lets a brand-new signup create their first org (no rows at all)", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(Promise.resolve([]));
      mockPrisma.projectClient.count.mockReturnValueOnce(Promise.resolve(0));

      expect(await gate(makeServiceWith(undefined))({ id: "new-1" })).toBe(
        true,
      );
    });

    // Portal clients are invited with role "member" and therefore DO hold a
    // Member row. This is the case the original gate got wrong: it treated any
    // membership as staff and let every client through.
    it("blocks a portal client whose only membership is role 'member'", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(
        Promise.resolve([{ role: "member" }]),
      );

      expect(
        await gate(makeServiceWith(undefined))({ id: "client-1" }),
      ).toBe(false);
      expect(mockPrisma.projectClient.count).not.toHaveBeenCalled();
    });

    it("blocks a client of several orgs (all role 'member')", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(
        Promise.resolve([{ role: "member" }, { role: "member" }]),
      );

      expect(
        await gate(makeServiceWith(undefined))({ id: "client-2" }),
      ).toBe(false);
    });

    it("blocks a user with no membership but a ProjectClient row", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(Promise.resolve([]));
      mockPrisma.projectClient.count.mockReturnValueOnce(Promise.resolve(2));

      expect(
        await gate(makeServiceWith(undefined))({ id: "client-3" }),
      ).toBe(false);
    });

    it("allows someone who is a client of one org but an owner of another", async () => {
      mockPrisma.member.findMany.mockReturnValueOnce(
        Promise.resolve([{ role: "member" }, { role: "owner" }]),
      );

      expect(await gate(makeServiceWith(undefined))({ id: "mixed-1" })).toBe(
        true,
      );
    });
  });

  describe("generateResetLink (ALS isolation)", () => {
    it("isolates ALS contexts so concurrent generates do not bleed URLs", async () => {
      let call = 0;
      (service.auth as unknown as {
        api: { requestPasswordReset: (args: { body: { email: string } }) => Promise<void> };
      }).api.requestPasswordReset = mock(async ({ body }) => {
        const store = (
          service as unknown as {
            adminResetStorage: {
              getStore: () => {
                capturedUrl: string | null;
                emailSent: boolean;
              } | undefined;
            };
          }
        ).adminResetStorage.getStore();
        await new Promise((r) => setTimeout(r, ++call * 5));
        if (store) {
          store.capturedUrl = `https://example.test/reset/${body.email}`;
          store.emailSent = true;
        }
      });

      const [a, b] = await Promise.all([
        service.generateResetLink("a@example.com", "org-1"),
        service.generateResetLink("b@example.com", "org-1"),
      ]);

      expect(a.url).toBe("https://example.test/reset/a@example.com");
      expect(b.url).toBe("https://example.test/reset/b@example.com");
    });
  });

  describe("assertInviteWithinPlan", () => {
    beforeEach(() => mockBilling.assertPlanLimit.mockReset());

    it("checks the clients limit for client invites and the members limit for staff", async () => {
      mockBilling.assertPlanLimit.mockResolvedValue(undefined);
      await service.assertInviteWithinPlan("org-1", "member");
      expect(mockBilling.assertPlanLimit).toHaveBeenCalledWith("org-1", "clients", 0);
      await service.assertInviteWithinPlan("org-1", "admin");
      expect(mockBilling.assertPlanLimit).toHaveBeenCalledWith("org-1", "members", 0);
      // Accepting: the invite itself is still pending, so one seat is reserved out of the count.
      await service.assertInviteWithinPlan("org-1", "member", 1);
      expect(mockBilling.assertPlanLimit).toHaveBeenCalledWith("org-1", "clients", 1);
    });

    it("turns the plan limit into a Better Auth error so the invite route returns 403", async () => {
      mockBilling.assertPlanLimit.mockRejectedValue(new ForbiddenException("You've reached the clients limit (5/5) on your Free plan. Please upgrade to continue."));
      const err = await service.assertInviteWithinPlan("org-1", "member").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(APIError);
      expect((err as APIError).status).toBe("FORBIDDEN");
      expect((err as APIError).message).toContain("clients limit (5/5)");
    });
  });
  describe("membership hooks keep contacts in sync", () => {
    interface MemberHookArgs {
      member: { id: string; userId: string; organizationId: string; role: string };
      previousRole?: string;
    }
    type Hook = (data: MemberHookArgs) => Promise<void>;
    interface OrgPlugin {
      id: string;
      options?: { organizationHooks?: Record<string, Hook> };
    }

    const sync = {
      detachMember: mock((): Promise<void> => Promise.resolve()),
      syncRoleChange: mock((): Promise<void> => Promise.resolve()),
    };

    let cache: SessionCache = new SessionCache();

    function hook(name: string): Hook {
      sync.detachMember.mockClear();
      sync.syncRoleChange.mockClear();
      cache = new SessionCache();
      const svc = new AuthService(
        mockConfig as unknown as ConfigService,
        mockPrisma as unknown as PrismaService,
        mockMail as unknown as MailService,
        mockBilling as unknown as BillingService,
        sync as never,
        {} as never,
        {} as never,
        cache,
      );
      const plugins = (svc.auth as unknown as { options: { plugins: OrgPlugin[] } }).options.plugins;
      const fn = plugins.find((p) => p.id === "organization")?.options?.organizationHooks?.[name];
      if (!fn) throw new Error(`missing hook ${name}`);
      return fn;
    }

    const client = { id: "m-1", userId: "u-1", organizationId: "org-1", role: "member" };

    it("afterRemoveMember detaches a removed client's contact", async () => {
      await hook("afterRemoveMember")({ member: client });
      expect(sync.detachMember).toHaveBeenCalledWith("org-1", "u-1");
    });

    it("afterRemoveMember ignores staff", async () => {
      await hook("afterRemoveMember")({ member: { ...client, role: "admin" } });
      expect(sync.detachMember).not.toHaveBeenCalled();
    });

    it("afterRemoveMember swallows sync errors", async () => {
      const fn = hook("afterRemoveMember");
      sync.detachMember.mockImplementationOnce(() => Promise.reject(new Error("db down")));
      await fn({ member: client });
    });

    it("both hooks clear the user's cached sessions and bearer tokens, staff or client", async () => {
      const removed = hook("afterRemoveMember");
      const removeSpy = spyOn(cache, "deleteUser");
      await removed({ member: { ...client, role: "admin" } });
      expect(removeSpy).toHaveBeenCalledWith("u-1");

      const updated = hook("afterUpdateMemberRole");
      const updateSpy = spyOn(cache, "deleteUser");
      await updated({ member: client, previousRole: "admin" });
      expect(updateSpy).toHaveBeenCalledWith("u-1");
    });

    it("afterUpdateMemberRole syncs the contact for the role change", async () => {
      await hook("afterUpdateMemberRole")({ member: { ...client, role: "admin" }, previousRole: "member" });
      expect(sync.syncRoleChange).toHaveBeenCalledWith("org-1", "u-1", "member", "admin");
    });
  });

  describe("afterCreateInvitation tells plan offers about the invite", () => {
    type InviteHook = (data: { invitation: { organizationId: string; email: string; role: string | null } }) => Promise<void>;
    const planOffers = { recordClientInvited: mock((): Promise<void> => Promise.resolve()) };
    const contactSync = { recordInvited: mock((): Promise<void> => Promise.resolve()) };

    function inviteHook(): InviteHook {
      const svc = new AuthService(
        mockConfig as unknown as ConfigService,
        mockPrisma as unknown as PrismaService,
        mockMail as unknown as MailService,
        mockBilling as unknown as BillingService,
        contactSync as never,
        {} as never,
        planOffers as never,
      );
      const plugins = (svc.auth as unknown as { options: { plugins: { id: string; options?: { organizationHooks?: Record<string, InviteHook> } }[] } }).options.plugins;
      const fn = plugins.find((p) => p.id === "organization")?.options?.organizationHooks?.afterCreateInvitation;
      if (!fn) throw new Error("missing afterCreateInvitation");
      return fn;
    }

    it("records the invite with its role", async () => {
      await inviteHook()({ invitation: { organizationId: "org-1", email: "c@x.com", role: "member" } });
      expect(planOffers.recordClientInvited).toHaveBeenCalledWith("org-1", "member");
    });

    it("keeps the invite working when recording fails", async () => {
      planOffers.recordClientInvited.mockImplementationOnce(() => Promise.reject(new Error("db down")));
      await inviteHook()({ invitation: { organizationId: "org-1", email: "c@x.com", role: null } });
      expect(contactSync.recordInvited).toHaveBeenCalled();
    });
  });

  describe("passwordless invitations", () => {
    const future: Date = new Date(Date.now() + 86_400_000);
    const portalInvite = {
      id: "inv-1",
      email: "jane@acme.com",
      role: "member",
      status: "pending",
      expiresAt: future,
      organizationId: "org-1",
      organization: { name: "Acme Agency" },
    };

    type SignInCall = { body: { email: string; name?: string; callbackURL: string; errorCallbackURL: string } };

    /** Stands in for Better Auth: hands the verify URL to sendMagicLink, as the plugin does. */
    function stubSignInMagicLink(): ReturnType<typeof mock> {
      const signInMagicLink = mock(async (call: SignInCall) => {
        await service.deliverMagicLink(
          call.body.email,
          `http://localhost:3001/api/auth/magic-link/verify?token=tok-1&callbackURL=${encodeURIComponent(call.body.callbackURL)}`,
        );
      });
      (service.auth as unknown as { api: { signInMagicLink: typeof signInMagicLink } }).api.signInMagicLink =
        signInMagicLink;
      return signInMagicLink;
    }

    describe("describeInvitation", () => {
      it("summarises a pending portal invitation", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));

        expect(await service.describeInvitation("inv-1")).toEqual({
          email: "jane@acme.com",
          organizationName: "Acme Agency",
          portal: true,
        });
      });

      it("marks a staff invitation as not a portal one", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() =>
          Promise.resolve({ ...portalInvite, role: "admin" }),
        );

        expect((await service.describeInvitation("inv-1"))?.portal).toBe(false);
      });

      it("returns null for an expired, used or unknown invitation", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() =>
          Promise.resolve({ ...portalInvite, expiresAt: new Date(Date.now() - 1000) }),
        );
        expect(await service.describeInvitation("inv-1")).toBeNull();

        mockPrisma.invitation.findUnique.mockImplementation(() =>
          Promise.resolve({ ...portalInvite, status: "accepted" }),
        );
        expect(await service.describeInvitation("inv-1")).toBeNull();

        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(null));
        expect(await service.describeInvitation("nope")).toBeNull();
      });
    });

    describe("startInviteSignIn", () => {
      beforeEach(() => {
        mockMail.authEmailChannel.mockReset();
        mockMail.authEmailChannel.mockImplementation(() => Promise.resolve({}));
      });

      afterEach(() => {
        mockMail.authEmailChannel.mockReset();
        mockMail.authEmailChannel.mockImplementation(() => Promise.resolve(null));
      });

      it("refuses rather than claim to email a link when the install has no trusted auth-email channel", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));
        mockMail.authEmailChannel.mockImplementation(() => Promise.resolve(null));
        const signIn = stubSignInMagicLink();

        const err: unknown = await service.startInviteSignIn("inv-1").catch((e: unknown) => e);

        expect(err).toBeInstanceOf(ServiceUnavailableException);
        expect((err as Error).message).toMatch(/use a password instead/i);
        expect(signIn).not.toHaveBeenCalled();
      });

      it("emails the link to a new invitee instead of handing it back to the caller", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));
        mockPrisma.contact.findFirst.mockImplementation(() => Promise.resolve({ name: "Jane Doe" }));
        const signIn = stubSignInMagicLink();

        const result = await service.startInviteSignIn("inv-1");

        expect(result).toEqual({ emailed: true });
        expect(JSON.stringify(result)).not.toContain("token");
        expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(1);
        // Through sendAuthEmail, which uses only the trusted channel, never the inviting workspace's settings.
        const [to, , html] = mockMail.sendAuthEmail.mock.calls[0] as unknown[];
        expect(to).toBe("jane@acme.com");
        expect(String(html)).toContain("http://localhost:3000/magic-link?token=tok-1");
        expect(mockMail.send).not.toHaveBeenCalled();
        const body = (signIn.mock.calls[0][0] as SignInCall).body;
        expect(body.email).toBe("jane@acme.com");
        expect(body.name).toBe("Jane Doe");
        expect(body.callbackURL).toBe("http://localhost:3000/accept-invite?id=inv-1");
      });

      it("names a new account after the email when the contact has no real name", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));
        mockPrisma.contact.findFirst.mockImplementation(() => Promise.resolve({ name: "jane@acme.com" }));
        const signIn = stubSignInMagicLink();

        await service.startInviteSignIn("inv-1");

        expect((signIn.mock.calls[0][0] as SignInCall).body.name).toBe("jane");
      });

      it("emails the link when the invitee already has an account, without renaming them", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));
        mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1" }));
        const signIn = stubSignInMagicLink();

        const result = await service.startInviteSignIn("inv-1");

        expect(result).toEqual({ emailed: true });
        expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(1);
        expect((signIn.mock.calls[0][0] as SignInCall).body.name).toBeUndefined();
      });

      describe("with the token from the invite email", () => {
        const token = (): string => inviteEmailToken(mockConfig.getOrThrow("BETTER_AUTH_SECRET"), "inv-1");

        beforeEach(() => {
          mockPrisma.invitation.findUnique.mockImplementation(() => Promise.resolve(portalInvite));
        });

        it("signs a new client in without a second email", async () => {
          stubSignInMagicLink();

          const result = (await service.startInviteSignIn("inv-1", token())) as { verifyQuery: string };

          expect(new URLSearchParams(result.verifyQuery).get("token")).toBe("tok-1");
          expect(mockMail.sendAuthEmail).not.toHaveBeenCalled();
        });

        it("does the same for an account whose email was never confirmed", async () => {
          mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ emailVerified: false }));
          stubSignInMagicLink();

          expect(await service.startInviteSignIn("inv-1", token())).toHaveProperty("verifyQuery");
        });

        it("still emails a link to an account with a confirmed email", async () => {
          mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ emailVerified: true }));
          stubSignInMagicLink();

          expect(await service.startInviteSignIn("inv-1", token())).toEqual({ emailed: true });
          expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(1);
        });

        it("still emails a link when the token is wrong", async () => {
          stubSignInMagicLink();

          expect(await service.startInviteSignIn("inv-1", `${token()}x`)).toEqual({ emailed: true });
        });

        it("refuses once the invitation is cancelled", async () => {
          mockPrisma.invitation.findUnique.mockImplementation(() =>
            Promise.resolve({ ...portalInvite, status: "canceled" }),
          );
          const signIn = stubSignInMagicLink();

          await expect(service.startInviteSignIn("inv-1", token())).rejects.toThrow(NotFoundException);
          expect(signIn).not.toHaveBeenCalled();
        });
      });

      it("refuses a staff invitation, which keeps the password form", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() =>
          Promise.resolve({ ...portalInvite, role: "admin" }),
        );
        const signIn = stubSignInMagicLink();

        await expect(service.startInviteSignIn("inv-1")).rejects.toThrow(BadRequestException);
        expect(signIn).not.toHaveBeenCalled();
      });

      it("refuses an invitation that is no longer pending", async () => {
        mockPrisma.invitation.findUnique.mockImplementation(() =>
          Promise.resolve({ ...portalInvite, status: "canceled" }),
        );
        const signIn = stubSignInMagicLink();

        await expect(service.startInviteSignIn("inv-1")).rejects.toThrow(NotFoundException);
        expect(signIn).not.toHaveBeenCalled();
      });
    });

    describe("deliverMagicLink", () => {
      it("never emails an address with no account, so the login page cannot create one", async () => {
        await service.deliverMagicLink("stranger@example.com", "http://localhost:3001/api/auth/magic-link/verify?token=t");

        expect(mockMail.sendAuthEmail).not.toHaveBeenCalled();
      });

      it("emails a link to the web app's confirm page rather than the API's verify endpoint", async () => {
        mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1" }));

        await service.deliverMagicLink(
          "jane@acme.com",
          "http://localhost:3001/api/auth/magic-link/verify?token=t&callbackURL=%2Fportal",
        );

        expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(1);
        const html = String((mockMail.sendAuthEmail.mock.calls[0] as unknown[])[2]);
        expect(html).toContain("http://localhost:3000/magic-link?token=t&callbackURL=%2Fportal");
        expect(html).not.toContain("/api/auth/magic-link/verify");
      });

      it("stops emailing an address after 3 links in 15 minutes", async () => {
        mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1" }));
        const verify = "http://localhost:3001/api/auth/magic-link/verify?token=t";

        for (let i = 0; i < 4; i++) await service.deliverMagicLink("Jane@acme.com", verify);
        await service.deliverMagicLink("other@acme.com", verify);

        expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(4);
        expect((mockMail.sendAuthEmail.mock.calls[3] as unknown[])[0]).toBe("other@acme.com");
      });

      describe("asked for from a workspace's custom domain", () => {
        const verifyFrom = (origin: string): string =>
          `http://localhost:3001/api/auth/magic-link/verify?token=t` +
          `&callbackURL=${encodeURIComponent(`${origin}/portal`)}` +
          `&errorCallbackURL=${encodeURIComponent(`${origin}/login?error=link`)}`;

        beforeEach(() => {
          mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1" }));
          mockPrisma.organization.findUnique.mockImplementation(() => Promise.resolve({ id: "org-1" }));
          mockPrisma.member.findFirst.mockImplementation(() => Promise.resolve({ id: "m-1" }));
        });

        it("opens the link, and returns from it, on WEB_URL, even for a member of that workspace", async () => {
          await service.deliverMagicLink("jane@acme.com", verifyFrom("https://portal.acme.com"));

          const html = String((mockMail.sendAuthEmail.mock.calls[0] as unknown[])[2]);
          expect(html).toContain("http://localhost:3000/magic-link?token=t");
          expect(html).not.toContain("portal.acme.com");
          expect(html).toContain(encodeURIComponent("http://localhost:3000/portal"));
          expect(html).toContain(encodeURIComponent("http://localhost:3000/login?error=link"));
        });
      });
    });

    describe("trustedOriginsFor", () => {
      const from = (host: string): Request =>
        new Request("http://internal/api/auth/sign-in/magic-link", { headers: { host } });

      it("trusts a workspace's custom domain when the request arrived on it", async () => {
        mockPrisma.organization.findUnique.mockImplementation(() => Promise.resolve({ id: "org-1" }));

        expect(await service.trustedOriginsFor(from("portal.acme.com:443"))).toContain("https://portal.acme.com");
      });

      it("trusts only the main origins for an unknown or unentitled host", async () => {
        expect(await service.trustedOriginsFor(from("evil.test"))).toEqual([
          "http://localhost:3000",
          "http://localhost:3001",
        ]);

        mockPrisma.organization.findUnique.mockImplementation(() => Promise.resolve({ id: "org-1" }));
        mockBilling.hasFeature.mockImplementation(() => Promise.resolve(false));
        expect(await service.trustedOriginsFor(from("portal.acme.com"))).not.toContain("https://portal.acme.com");
      });

      it("skips the lookup for the main site and server-side calls", async () => {
        await service.trustedOriginsFor(from("localhost:3000"));
        await service.trustedOriginsFor(undefined);

        expect(mockPrisma.organization.findUnique).not.toHaveBeenCalled();
      });
    });

    describe("signInLinksAvailable", () => {
      afterEach(() => {
        mockMail.authEmailChannel.mockReset();
        mockMail.authEmailChannel.mockImplementation(() => Promise.resolve(null));
      });

      it("is true when the install has a trusted auth-email channel", async () => {
        mockMail.authEmailChannel.mockImplementation(() => Promise.resolve({ organizationId: "org-1" }));
        expect(await service.signInLinksAvailable()).toBe(true);
      });

      it("is false when there is none", async () => {
        expect(await service.signInLinksAvailable()).toBe(false);
      });

      it("is false when the channel can't be checked", async () => {
        mockMail.authEmailChannel.mockImplementation(() => Promise.reject(new Error("db down")));
        expect(await service.signInLinksAvailable()).toBe(false);
      });
    });
  });

  describe("setPassword", () => {
    type GetSession = (args: { headers: Headers }) => Promise<unknown>;

    function givenSession(createdAt: Date | null): void {
      const getSession: GetSession = async (): Promise<unknown> =>
        createdAt ? { user: { id: "u-1" }, session: { createdAt } } : null;
      (service.auth as unknown as { api: { getSession: GetSession } }).api.getSession = getSession;
    }

    function spyAlert(): ReturnType<typeof mock> {
      const sendAlert = mock((_userId: string, _alert: unknown): Promise<void> => Promise.resolve());
      (service as unknown as { sendAlert: typeof sendAlert }).sendAlert = sendAlert;
      return sendAlert;
    }

    it("sets a first password through Better Auth with the caller's session, and alerts the user", async () => {
      givenSession(new Date(Date.now() - 60_000));
      const sendAlert = spyAlert();
      const setPassword = mock((_args: unknown): Promise<unknown> => Promise.resolve({ status: true }));
      (service.auth as unknown as { api: { setPassword: typeof setPassword } }).api.setPassword = setPassword;

      await service.setPassword({ cookie: "session=abc" }, "correct horse");

      const call = (setPassword.mock.calls[0] as unknown as [{ body: unknown; headers: Headers }])[0];
      expect(call.body).toEqual({ newPassword: "correct horse" });
      expect(call.headers.get("cookie")).toBe("session=abc");
      expect(sendAlert).toHaveBeenCalledWith("u-1", { kind: "password_set" });
    });

    it("refuses a session signed in more than 10 minutes ago, before touching the password", async () => {
      givenSession(new Date(Date.now() - 11 * 60_000));
      const sendAlert = spyAlert();
      const setPassword = mock((_args: unknown): Promise<unknown> => Promise.resolve({ status: true }));
      (service.auth as unknown as { api: { setPassword: typeof setPassword } }).api.setPassword = setPassword;

      const err: unknown = await service.setPassword({ cookie: "session=abc" }, "correct horse").catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).message).toMatch(/sign in again/i);
      expect(setPassword).not.toHaveBeenCalled();
      expect(sendAlert).not.toHaveBeenCalled();
    });

    it("refuses without a session", async () => {
      givenSession(null);
      await expect(service.setPassword({}, "correct horse")).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it("turns Better Auth's refusal into a 400, without an alert", async () => {
      givenSession(new Date());
      const sendAlert = spyAlert();
      (service.auth as unknown as { api: { setPassword: () => Promise<never> } }).api.setPassword = () =>
        Promise.reject(new APIError("BAD_REQUEST", { message: "Password already set" }));

      await expect(service.setPassword({}, "correct horse")).rejects.toThrow(BadRequestException);
      expect(sendAlert).not.toHaveBeenCalled();
    });
  });
});

describe("AuthService two-factor wiring", () => {
  interface AuthPlugin {
    id: string;
    options?: {
      allowPasswordless?: boolean;
      issuer?: string;
      backupCodeOptions?: { amount?: number; length?: number; storeBackupCodes?: unknown };
    };
  }
  interface AuthOptions {
    plugins: AuthPlugin[];
    session?: { additionalFields?: Record<string, unknown> };
  }
  function authOptions(): AuthOptions {
    return (makeService().auth as unknown as { options: AuthOptions }).options;
  }

  it("registers the two-factor plugin with passwordless enable and encrypted codes", () => {
    const plugin: AuthPlugin | undefined = authOptions().plugins.find((p) => p.id === "two-factor");
    expect(plugin).toBeDefined();
    expect(plugin?.options?.issuer).toBe("Atrium");
    expect(plugin?.options?.allowPasswordless).toBe(true);
    expect(plugin?.options?.backupCodeOptions).toEqual({ amount: 10, length: 10, storeBackupCodes: "encrypted" });
  });

  it("declares session.secondFactor as a non-input field", () => {
    expect(authOptions().session?.additionalFields?.secondFactor).toEqual({
      type: "string",
      required: false,
      input: false,
    });
  });
});

describe("AuthService session second-factor stamp", () => {
  type CreateBefore = (
    session: Record<string, unknown>,
    ctx: unknown,
  ) => Promise<{ data: Record<string, unknown> }>;
  function createBefore(): CreateBefore {
    const options = (makeService().auth as unknown as {
      options: { databaseHooks: { session: { create: { before: CreateBefore } } } };
    }).options;
    return options.databaseHooks.session.create.before;
  }

  it("stamps a surviving password sign-in by a 2FA user as a trusted device", async () => {
    mockPrisma.user.findUnique.mockImplementationOnce((() =>
      Promise.resolve({ twoFactorEnabled: true })) as unknown as () => Promise<null>);
    const result = await createBefore()({ userId: "u1" }, { path: "/sign-in/email", context: { session: null } });
    expect(result.data.secondFactor).toBe("trusted_device");
  });

  it("carries the caller's verified factor into the session change-password mints", async () => {
    const result = await createBefore()(
      { userId: "u1" },
      { path: "/change-password", context: { session: { session: { secondFactor: "totp" }, user: { id: "u1" } } } },
    );
    expect(result.data.secondFactor).toBe("totp");
  });

  it("leaves a magic-link session unmarked", async () => {
    const result = await createBefore()({ userId: "u1" }, { path: "/magic-link/verify", context: { session: null } });
    expect(result.data.secondFactor).toBeNull();
  });
});

describe("AuthService passkey wiring", () => {
  interface PasskeyPlugin {
    id: string;
    options?: Record<string, unknown>;
  }
  function passkeyPlugin(): PasskeyPlugin | undefined {
    const plugins = (makeService().auth as unknown as { options: { plugins: PasskeyPlugin[] } }).options.plugins;
    return plugins.find((p) => p.id === "passkey");
  }

  afterEach(() => {
    webUrl = "http://localhost:3000";
  });

  it("pins passkeys to the web address and requires user verification", () => {
    webUrl = "https://app.example.com";
    expect(passkeyPlugin()?.options).toEqual({
      rpID: "app.example.com",
      rpName: "Atrium",
      origin: "https://app.example.com",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
  });

  it("leaves passkeys out on a plain-http install", () => {
    webUrl = "http://portal.lan";
    expect(passkeyPlugin()).toBeUndefined();
  });
});

describe("AuthService invite acceptance needs a proven inbox when email works", () => {
  interface AcceptArgs {
    invitation: { organizationId: string; role: string | null };
    user: { id: string; email: string; emailVerified: boolean };
  }
  type AcceptHook = (data: AcceptArgs) => Promise<void>;

  function acceptHook(): AcceptHook {
    const plugins = (makeService().auth as unknown as {
      options: { plugins: { id: string; options?: { organizationHooks?: { beforeAcceptInvitation?: AcceptHook } } }[] };
    }).options.plugins;
    const fn = plugins.find((p) => p.id === "organization")?.options?.organizationHooks?.beforeAcceptInvitation;
    if (!fn) throw new Error("missing beforeAcceptInvitation");
    return fn;
  }

  const invitation = { organizationId: "org-1", role: "member" };
  const user = { id: "u-1", email: "jane@acme.com", emailVerified: false };

  beforeEach(() => {
    mockMail.authEmailChannel.mockReset();
    mockMail.authEmailChannel.mockImplementation(() => Promise.resolve(null));
    mockBilling.assertPlanLimit.mockReset();
    mockBilling.assertPlanLimit.mockImplementation(() => Promise.resolve());
  });

  it("lets a verified user join without asking whether email works", async () => {
    await acceptHook()({ invitation, user: { ...user, emailVerified: true } });
    expect(mockMail.authEmailChannel).not.toHaveBeenCalled();
    expect(mockBilling.assertPlanLimit).toHaveBeenCalled();
  });

  it("refuses an unverified user when the install has a trusted auth-email channel", async () => {
    mockMail.authEmailChannel.mockImplementation(() => Promise.resolve({}));
    const err: unknown = await acceptHook()({ invitation, user }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).status).toBe("FORBIDDEN");
    expect((err as APIError).body?.code).toBe("EMAIL_NOT_VERIFIED");
    expect((err as APIError).message).toMatch(/confirm/i);
  });

  it("refuses an unverified user when the channel can't be checked", async () => {
    mockMail.authEmailChannel.mockImplementation(() => Promise.reject(new Error("db down")));
    const err: unknown = await acceptHook()({ invitation, user }).catch((e: unknown) => e);
    expect((err as APIError).body?.code).toBe("EMAIL_NOT_VERIFIED");
  });

  it("lets an unverified user join when there is no trusted channel (unchanged behaviour)", async () => {
    await acceptHook()({ invitation, user });
    expect(mockMail.authEmailChannel).toHaveBeenCalled();
    expect(mockBilling.assertPlanLimit).toHaveBeenCalled();
  });
});

describe("AuthService verification email routing", () => {
  type SendVerification = (data: { user: { id: string; email: string }; url: string; token: string }) => Promise<void>;

  const verifyUrl = (callbackURL: string): string =>
    `http://localhost:3001/api/auth/verify-email?token=jwt&callbackURL=${encodeURIComponent(callbackURL)}`;
  const user = { id: "u-new", email: "Jane@Acme.com" };

  function sendVerification(): SendVerification {
    return (makeService().auth as unknown as {
      options: { emailVerification: { sendVerificationEmail: SendVerification } };
    }).options.emailVerification.sendVerificationEmail;
  }

  beforeEach(() => {
    mockMail.send.mockReset();
    mockMail.sendAuthEmail.mockReset();
    mockMail.sendAuthEmail.mockImplementation(() => Promise.resolve({ sent: true, viaOrgConfig: false }));
  });

  it("goes only through sendAuthEmail, even when the link returns to a workspace's invitation", async () => {
    // A workspace admin must not be able to route the link through their own SMTP server by
    // pointing callbackURL at their invitation: sendAuthEmail uses only the trusted channel.
    await sendVerification()({ user, url: verifyUrl("http://localhost:3000/accept-invite?id=inv-1"), token: "jwt" });

    expect(mockMail.sendAuthEmail).toHaveBeenCalledTimes(1);
    const [to, subject] = mockMail.sendAuthEmail.mock.calls[0] as unknown[];
    expect(to).toBe("Jane@Acme.com");
    expect(subject).toBe("Verify your email address");
    expect(mockMail.send).not.toHaveBeenCalled();
  });

  it("returns to WEB_URL even when asked for from a workspace's custom domain", async () => {
    await sendVerification()({ user, url: verifyUrl("https://portal.acme.com/accept-invite?id=inv-1"), token: "jwt" });

    const html = String((mockMail.sendAuthEmail.mock.calls[0] as unknown[])[2]);
    expect(html).not.toContain("portal.acme.com");
    expect(html).toContain(encodeURIComponent("http://localhost:3000/accept-invite?id=inv-1"));
  });

  it("logs rather than fails the sign-up when the email can't be sent", async () => {
    mockMail.sendAuthEmail.mockImplementation(() => Promise.reject(new Error("smtp down")));
    await sendVerification()({ user, url: verifyUrl("http://localhost:3000/dashboard"), token: "jwt" });
  });
});

describe("AuthService magic-link sign-in into an unproven account", () => {
  beforeEach(() => {
    mockPrisma.verification.findFirst.mockReset();
    mockPrisma.verification.findFirst.mockImplementation(() => Promise.resolve(null));
    mockPrisma.user.findFirst.mockReset();
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve(null));
  });

  function tokenFor(email: string): void {
    mockPrisma.verification.findFirst.mockImplementation(() =>
      Promise.resolve({ value: JSON.stringify({ type: "magic-link", email }) }),
    );
  }

  it("names the account a token signs in to when its email was never proven", async () => {
    tokenFor("jane@acme.com");
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1", emailVerified: false }));

    expect(await makeService().unprovenMagicLinkUser("tok-1")).toBe("u-1");
    const [args] = mockPrisma.verification.findFirst.mock.calls[0] as unknown as [{ where: { identifier: string } }];
    expect(args.where.identifier).toBe("magic-link:tok-1");
  });

  it("leaves an already-verified account alone", async () => {
    tokenFor("jane@acme.com");
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1", emailVerified: true }));
    expect(await makeService().unprovenMagicLinkUser("tok-1")).toBeNull();
  });

  it("ignores unknown tokens, unreadable rows and new addresses", async () => {
    expect(await makeService().unprovenMagicLinkUser("nope")).toBeNull();
    mockPrisma.verification.findFirst.mockImplementation(() => Promise.resolve({ value: "not json" }));
    expect(await makeService().unprovenMagicLinkUser("tok-1")).toBeNull();
    tokenFor("new@acme.com");
    expect(await makeService().unprovenMagicLinkUser("tok-1")).toBeNull();
    expect(await makeService().unprovenMagicLinkUser(undefined)).toBeNull();
  });

  it("fails the sign-in when the lookup fails, rather than skipping the clean-up", async () => {
    mockPrisma.verification.findFirst.mockImplementation(() => Promise.reject(new Error("db down")));
    await expect(makeService().unprovenMagicLinkUser("tok-1")).rejects.toThrow("db down");
  });

  it("strips the account's earlier access and forgets its cached sessions", async () => {
    const count = (n: number) => mock((_args: unknown) => Promise.resolve({ count: n }));
    const prisma = {
      ...mockPrisma,
      account: { deleteMany: count(1) },
      session: { deleteMany: count(1) },
      passkey: { deleteMany: count(1) },
      twoFactor: { deleteMany: count(1) },
      user: { ...mockPrisma.user, update: mock((_args: unknown) => Promise.resolve({})) },
      apiKey: { updateMany: count(1) },
      mcpGrant: { deleteMany: count(0) },
      mcpPendingGrant: { deleteMany: count(0) },
      oauthAccessToken: { deleteMany: count(0) },
      oauthRefreshToken: { deleteMany: count(0) },
      pushSubscription: { deleteMany: count(0) },
      $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    const cache = new SessionCache();
    cache.set("squatter-token", { user: { id: "u-1" }, session: {}, expiresAt: Date.now() + 60_000 } as never);
    const service = new AuthService(
      mockConfig as unknown as ConfigService,
      prisma as unknown as PrismaService,
      mockMail as unknown as MailService,
      mockBilling as unknown as BillingService,
      {} as never,
      {} as never,
      {} as never,
      cache,
    );

    await service.stripUnprovenAccess("u-1", "owner-token");

    expect((prisma.session.deleteMany.mock.calls[0][0] as { where: unknown }).where).toEqual({
      userId: "u-1",
      token: { not: "owner-token" },
    });
    expect((prisma.account.deleteMany.mock.calls[0][0] as { where: unknown }).where).toEqual({
      userId: "u-1",
      providerId: "credential",
    });
    expect(cache.get("squatter-token")).toBeUndefined();
    expect(prisma.passkey.deleteMany).toHaveBeenCalled();
    expect(prisma.twoFactor.deleteMany).toHaveBeenCalled();
    expect(prisma.apiKey.updateMany).toHaveBeenCalled();
  });

  it("fails closed when stripping fails: undoes the proof, drops the new session and fails the request", async () => {
    const prisma = {
      ...mockPrisma,
      $transaction: mock((_ops: unknown) => Promise.reject(new Error("db down"))),
      account: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      session: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 1 })) },
      passkey: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      twoFactor: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      user: { ...mockPrisma.user, update: mock((_args: unknown) => Promise.resolve({})) },
      apiKey: { updateMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      mcpGrant: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      mcpPendingGrant: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      oauthAccessToken: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      oauthRefreshToken: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      pushSubscription: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
    };
    const cache = new SessionCache();
    cache.set("owner-token", { user: { id: "u-1" }, session: {}, expiresAt: Date.now() + 60_000 } as never);
    cache.setBearer("apiKey:hash", { user: { id: "u-1" }, session: {}, expiresAt: Date.now() + 60_000 } as never);
    const service = new AuthService(
      mockConfig as unknown as ConfigService,
      prisma as unknown as PrismaService,
      mockMail as unknown as MailService,
      mockBilling as unknown as BillingService,
      {} as never,
      {} as never,
      {} as never,
      cache,
    );

    const err: unknown = await service.stripUnprovenAccess("u-1", "owner-token").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).body?.code).toBe("EMAIL_PROOF_FAILED");
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "u-1" }, data: { emailVerified: false } });
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { token: "owner-token" } });
    expect(cache.get("owner-token")).toBeUndefined();
    expect(cache.getBearer("apiKey:hash")).toBeUndefined();
  });

  it("still fails the request when undoing the proof fails too", async () => {
    const failsAfterFirstCall = () =>
      mock((_args: unknown): Promise<unknown> => Promise.reject(new Error("db down"))).mockImplementationOnce(() =>
        Promise.resolve({ count: 0 }),
      );
    const prisma = {
      ...mockPrisma,
      $transaction: mock((_ops: unknown) => Promise.reject(new Error("db down"))),
      account: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      // The first call builds the (failing) transaction; the second is the undo, which fails too.
      session: { deleteMany: failsAfterFirstCall() },
      passkey: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      twoFactor: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      user: { ...mockPrisma.user, update: failsAfterFirstCall() },
      apiKey: { updateMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      mcpGrant: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      mcpPendingGrant: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      oauthAccessToken: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      oauthRefreshToken: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
      pushSubscription: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 0 })) },
    };
    const service = new AuthService(
      mockConfig as unknown as ConfigService,
      prisma as unknown as PrismaService,
      mockMail as unknown as MailService,
      mockBilling as unknown as BillingService,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(service.stripUnprovenAccess("u-1", "owner-token")).rejects.toBeInstanceOf(APIError);
  });
});

describe("AuthService verify-email link into an unproven account", () => {
  const SECRET: string = "x".repeat(32);

  function verifyToken(payload: object, secret: string = SECRET): string {
    const encode = (part: object): string => Buffer.from(JSON.stringify(part)).toString("base64url");
    const now: number = Math.floor(Date.now() / 1000);
    const unsigned = `${encode({ alg: "HS256" })}.${encode({ iat: now, exp: now + 3600, ...payload })}`;
    return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
  }

  beforeEach(() => {
    mockPrisma.user.findFirst.mockReset();
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1", emailVerified: false }));
    mockPrisma.invitation.findFirst.mockReset();
    mockPrisma.invitation.findFirst.mockImplementation(() => Promise.resolve(null));
  });

  it("fails the link when its lookup fails, rather than skipping the clean-up", async () => {
    mockPrisma.user.findFirst.mockImplementation(() => Promise.reject(new Error("db down")));
    const token: string = verifyToken({ email: "jane@acme.com", userId: "u-1" });
    await expect(makeService().unprovenVerifyEmailUser(token, null, SECRET)).rejects.toThrow("db down");
  });

  it("names the account whenever the link is opened without that account's session", async () => {
    const token: string = verifyToken({ email: "jane@acme.com", userId: "u-1" });
    expect(await makeService().unprovenVerifyEmailUser(token, null, SECRET)).toBe("u-1");
    expect(await makeService().unprovenVerifyEmailUser(token, "someone-else", SECRET)).toBe("u-1");
  });

  it("names a plain owner signup confirmed on another device too, invite or not", async () => {
    // Owner's call: security over convenience. Their pre-confirmation sign-in methods go; the landing page explains.
    const token: string = verifyToken({ email: "owner@acme.com", userId: "u-1" });
    expect(await makeService().unprovenVerifyEmailUser(token, null, SECRET)).toBe("u-1");
    expect(mockPrisma.invitation.findFirst).not.toHaveBeenCalled();
  });

  it("leaves the account alone when opened in the browser that signed up", async () => {
    const token: string = verifyToken({ email: "jane@acme.com", userId: "u-1" });
    expect(await makeService().unprovenVerifyEmailUser(token, "u-1", SECRET)).toBeNull();
  });

  it("reads the token with the secret Better Auth signs with, not the one the service started with", async () => {
    // With BETTER_AUTH_SECRETS set, Better Auth signs with its first entry; ctx.context.secret carries it.
    const rotated: string = "r".repeat(32);
    const token: string = verifyToken({ email: "jane@acme.com", userId: "u-1" }, rotated);
    expect(await makeService().unprovenVerifyEmailUser(token, null, rotated)).toBe("u-1");
    expect(await makeService().unprovenVerifyEmailUser(token, null, SECRET)).toBeNull();
  });

  it("ignores verified accounts, forged or mismatched tokens", async () => {
    const service = makeService();
    const forged: string = verifyToken({ email: "jane@acme.com" }, "y".repeat(32));
    expect(await service.unprovenVerifyEmailUser(forged, null, SECRET)).toBeNull();
    const mismatched: string = verifyToken({ email: "jane@acme.com", userId: "u-2" });
    expect(await service.unprovenVerifyEmailUser(mismatched, null, SECRET)).toBeNull();
    expect(await service.unprovenVerifyEmailUser("junk", null, SECRET)).toBeNull();
    mockPrisma.user.findFirst.mockImplementation(() => Promise.resolve({ id: "u-1", emailVerified: true }));
    expect(await service.unprovenVerifyEmailUser(verifyToken({ email: "jane@acme.com" }), null, SECRET)).toBeNull();
  });
});

describe("AuthService refuses new sign-in methods before the email is confirmed", () => {
  beforeEach(() => {
    mockMail.authEmailChannel.mockReset();
    mockMail.authEmailChannel.mockImplementation(() => Promise.resolve(null));
    mockPrisma.user.findUnique.mockReset();
    mockPrisma.member.findMany.mockReset();
    mockPrisma.member.findMany.mockImplementation(() => Promise.resolve([{ organizationId: "org-1" }]));
  });

  afterEach(() => {
    mockPrisma.member.findMany.mockReset();
    mockPrisma.member.findMany.mockImplementation(() => Promise.resolve([]));
  });

  it("refuses an unconfirmed user when the install has a trusted auth-email channel", async () => {
    mockPrisma.user.findUnique.mockImplementation((() => Promise.resolve({ email: "jane@acme.com", emailVerified: false })) as never);
    mockMail.authEmailChannel.mockImplementation(() => Promise.resolve({}));

    const err: unknown = await makeService().assertEmailProvenForSignInMethod("u-1").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).status).toBe("FORBIDDEN");
    expect((err as APIError).body?.code).toBe("EMAIL_NOT_VERIFIED");
    expect((err as APIError).message).toMatch(/confirm your email address first/i);
  });

  it("allows it when there is no trusted channel for the confirmation email", async () => {
    mockPrisma.user.findUnique.mockImplementation((() => Promise.resolve({ email: "jane@acme.com", emailVerified: false })) as never);
    await makeService().assertEmailProvenForSignInMethod("u-1");
  });

  it("allows a confirmed user", async () => {
    mockPrisma.user.findUnique.mockImplementation((() => Promise.resolve({ emailVerified: true })) as never);
    await makeService().assertEmailProvenForSignInMethod("u-1");
    expect(mockMail.authEmailChannel).not.toHaveBeenCalled();
  });
});

describe("AuthService admin-issued password resets", () => {
  type SendReset = (data: { user: { id: string; email: string }; url: string; token: string }) => Promise<void>;

  beforeEach(() => {
    mockPrisma.verification.create.mockClear();
    mockPrisma.verification.findFirst.mockReset();
    mockPrisma.verification.findFirst.mockImplementation(() => Promise.resolve(null));
    mockPrisma.member.findFirst.mockReset();
    mockPrisma.member.findFirst.mockImplementation(() => Promise.resolve(null));
    mockPrisma.invitation.findFirst.mockReset();
    mockPrisma.invitation.findFirst.mockImplementation(() => Promise.resolve(null));
    mockMail.sendAuthEmail.mockReset();
    mockMail.sendAuthEmail.mockImplementation(() => Promise.resolve({ sent: false, viaOrgConfig: false }));
  });

  it("marks a token an admin asked for with the issuing workspace", async () => {
    const service = makeService();
    const send: SendReset = (service.auth as unknown as {
      options: { emailAndPassword: { sendResetPassword: SendReset } };
    }).options.emailAndPassword.sendResetPassword;
    (service.auth as unknown as { api: { requestPasswordReset: () => Promise<void> } }).api.requestPasswordReset =
      () => send({ user: { id: "u-1", email: "jane@acme.com" }, url: "http://x/reset-password/tok-1", token: "tok-1" });

    await service.generateResetLink("jane@acme.com", "org-1");

    const [args] = mockPrisma.verification.create.mock.calls[0] as unknown as [
      { data: { identifier: string; value: string; expiresAt: Date } },
    ];
    expect(args.data.identifier).toBe("admin-reset:tok-1");
    expect(args.data.value).toBe("org-1");
    expect(args.data.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("hands the admin no link, and emails none, when the marker can't be recorded", async () => {
    mockPrisma.verification.create.mockImplementationOnce(() => Promise.reject(new Error("db down")));
    const service = makeService();
    const send: SendReset = (service.auth as unknown as {
      options: { emailAndPassword: { sendResetPassword: SendReset } };
    }).options.emailAndPassword.sendResetPassword;
    // Better Auth swallows errors from sendResetPassword, so the request itself "succeeds".
    (service.auth as unknown as { api: { requestPasswordReset: () => Promise<void> } }).api.requestPasswordReset =
      () =>
        send({ user: { id: "u-1", email: "jane@acme.com" }, url: "http://x/reset-password/tok-1", token: "tok-1" }).catch(
          () => undefined,
        );

    await expect(service.generateResetLink("jane@acme.com", "org-1")).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(mockMail.sendAuthEmail).not.toHaveBeenCalled();
  });

  it("does not mark a reset the person asked for themselves", async () => {
    const send: SendReset = (makeService().auth as unknown as {
      options: { emailAndPassword: { sendResetPassword: SendReset } };
    }).options.emailAndPassword.sendResetPassword;
    await send({ user: { id: "u-1", email: "jane@acme.com" }, url: "http://x/reset-password/tok-1", token: "tok-1" });
    expect(mockPrisma.verification.create).not.toHaveBeenCalled();
    // A reset link is a credential: only through sendAuthEmail, never a workspace's settings directly.
    const [to, subject] = mockMail.sendAuthEmail.mock.calls[0] as unknown[];
    expect([to, subject]).toEqual(["jane@acme.com", "Reset your password"]);
    expect(mockMail.send).not.toHaveBeenCalled();
  });

  it("refuses an admin token once the person is in another workspace", async () => {
    mockPrisma.verification.findFirst.mockImplementation(((args: { where: { identifier: string } }) =>
      Promise.resolve(args.where.identifier.startsWith("admin-reset:") ? { value: "org-1" } : { value: "u-1" })) as never);
    mockPrisma.user.findUnique.mockImplementation((() => Promise.resolve({ id: "u-1", email: "jane@acme.com" })) as never);
    mockPrisma.member.findFirst.mockImplementation(() => Promise.resolve({ id: "m-2" }));

    const err: unknown = await makeService().assertAdminResetStillAllowed("tok-1").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).status).toBe("FORBIDDEN");
    expect((err as APIError).message).toMatch(/forgot password/i);
  });

  it("allows tokens without an admin marker, and ignores a missing token", async () => {
    const service = makeService();
    await service.assertAdminResetStillAllowed("tok-1");
    await service.assertAdminResetStillAllowed(undefined);
  });
});

describe("AuthService password reset as first proof of the email", () => {
  type OnPasswordReset = (data: { user: { id: string; emailVerified: boolean } }) => Promise<void>;
  const count = (n: number) => mock((_args: unknown) => Promise.resolve({ count: n }));

  function resetService(marker: { id: string } | null = null, transactionFails: boolean = false) {
    const prisma = {
      ...mockPrisma,
      verification: {
        ...mockPrisma.verification,
        findFirst: mock((args: { where: { identifier: string } }): Promise<unknown> =>
          Promise.resolve(args.where.identifier.startsWith("admin-reset:") ? marker : null),
        ),
      },
      account: { deleteMany: count(0) },
      session: { deleteMany: count(1) },
      passkey: { deleteMany: count(1) },
      twoFactor: { deleteMany: count(1) },
      user: { ...mockPrisma.user, update: mock((_args: unknown) => Promise.resolve({})) },
      apiKey: { updateMany: count(1) },
      mcpGrant: { deleteMany: count(1) },
      mcpPendingGrant: { deleteMany: count(0) },
      oauthAccessToken: { deleteMany: count(0) },
      oauthRefreshToken: { deleteMany: count(0) },
      pushSubscription: { deleteMany: count(0) },
      $transaction: mock((ops: Promise<unknown>[]): Promise<unknown> =>
        transactionFails ? Promise.reject(new Error("db down")) : Promise.all(ops),
      ),
    };
    const cache = new SessionCache();
    cache.set("squatter-token", { user: { id: "u-1" }, session: {}, expiresAt: Date.now() + 60_000 } as never);
    const service = new AuthService(
      mockConfig as unknown as ConfigService,
      prisma as unknown as PrismaService,
      mockMail as unknown as MailService,
      mockBilling as unknown as BillingService,
      {} as never,
      {} as never,
      {} as never,
      cache,
    );
    return { service, prisma, cache };
  }

  const verifiedCalls = (prisma: ReturnType<typeof resetService>["prisma"]): unknown[] =>
    prisma.user.update.mock.calls
      .map((call: unknown[]) => call[0])
      .filter((args: unknown) => (args as { data: { emailVerified?: boolean } }).data.emailVerified === true);

  it("strips a squatter's setup but keeps the new password, then marks the email verified", async () => {
    const { service, prisma, cache } = resetService();

    await service.proveEmailByPasswordReset({ id: "u-1", emailVerified: false }, "tok-1");

    expect((prisma.account.deleteMany.mock.calls[0][0] as { where: unknown }).where).toEqual({ id: { in: [] } });
    expect((prisma.session.deleteMany.mock.calls[0][0] as { where: unknown }).where).toEqual({ userId: "u-1" });
    expect(prisma.passkey.deleteMany).toHaveBeenCalled();
    expect(prisma.twoFactor.deleteMany).toHaveBeenCalled();
    expect(prisma.apiKey.updateMany).toHaveBeenCalled();
    expect(prisma.mcpGrant.deleteMany).toHaveBeenCalled();
    expect(cache.get("squatter-token")).toBeUndefined();
    expect(prisma.user.update).toHaveBeenLastCalledWith({ where: { id: "u-1" }, data: { emailVerified: true } });
  });

  it("does not count an admin-issued link as proof", async () => {
    // Such a link may have been handed to the admin rather than emailed.
    const { service, prisma } = resetService({ id: "marker-1" });

    await service.proveEmailByPasswordReset({ id: "u-1", emailVerified: false }, "tok-1");

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(verifiedCalls(prisma)).toEqual([]);
  });

  it("does nothing for an account already verified, or without a token", async () => {
    const { service, prisma } = resetService();

    await service.proveEmailByPasswordReset({ id: "u-1", emailVerified: true }, "tok-1");
    await service.proveEmailByPasswordReset({ id: "u-1", emailVerified: false }, null);

    expect(prisma.verification.findFirst).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("fails closed: when revoking fails, the email stays unverified and the request fails", async () => {
    const { service, prisma } = resetService(null, true);

    const err: unknown = await service
      .proveEmailByPasswordReset({ id: "u-1", emailVerified: false }, "tok-1")
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).body?.code).toBe("EMAIL_PROOF_FAILED");
    expect(verifiedCalls(prisma)).toEqual([]);
  });

  it("fails the request when the admin-link check fails, without marking the email verified", async () => {
    const { service, prisma } = resetService();
    prisma.verification.findFirst.mockImplementation(() => Promise.reject(new Error("db down")));

    await expect(service.proveEmailByPasswordReset({ id: "u-1", emailVerified: false }, "tok-1")).rejects.toBeInstanceOf(APIError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(verifiedCalls(prisma)).toEqual([]);
  });

  it("runs from Better Auth's onPasswordReset, with the token the request used", async () => {
    const { service } = resetService();
    const prove = spyOn(service, "proveEmailByPasswordReset").mockImplementation(() => Promise.resolve());
    const onPasswordReset: OnPasswordReset = (service.auth as unknown as {
      options: { emailAndPassword: { onPasswordReset: OnPasswordReset } };
    }).options.emailAndPassword.onPasswordReset;
    const store = (service as unknown as {
      firstEmailProof: { run: <T>(value: { unprovenUserId: string | null; resetToken: string | null }, fn: () => T) => T };
    }).firstEmailProof;

    await store.run({ unprovenUserId: null, resetToken: "tok-1" }, () =>
      onPasswordReset({ user: { id: "u-1", emailVerified: false } }),
    );
    await onPasswordReset({ user: { id: "u-1", emailVerified: false } });

    expect(prove.mock.calls[0]).toEqual([{ id: "u-1", emailVerified: false }, "tok-1"]);
    expect(prove.mock.calls[1]).toEqual([{ id: "u-1", emailVerified: false }, null]);
  });
});
