import { describe, expect, it } from "bun:test";
import { ForbiddenException } from "@nestjs/common";
import type { SSOUserResolutionInput } from "@better-auth/sso";
import { SsoAccessResolver } from "./sso-access.service";

interface World {
  provider: { domain: string; domainVerified: boolean; organizationId: string } | null;
  settings: { ssoAdminGroup: string | null; ssoGroupClaim: string } | null;
  user: { id: string } | null;
  member: { id: string; role: string; ssoProvisioned: boolean; userId?: string; organizationId?: string } | null;
  planAllowsSso: boolean;
  seatsLeft: boolean;
}

function setup(overrides: Partial<World> = {}) {
  const world: World = {
    provider: { domain: "example.com", domainVerified: true, organizationId: "org1" },
    settings: { ssoAdminGroup: null, ssoGroupClaim: "groups" },
    user: { id: "u1" },
    member: { id: "m1", role: "admin", ssoProvisioned: false, userId: "u1", organizationId: "org1" },
    planAllowsSso: true,
    seatsLeft: true,
    ...overrides,
  };
  const created: { model: string; data: Record<string, unknown> }[] = [];
  const deleted: unknown[] = [];
  const cacheCleared: string[] = [];
  const prisma = {
    ssoProvider: { findUnique: async () => world.provider },
    systemSettings: { findUnique: async () => world.settings },
    user: { findUnique: async () => world.user },
    member: {
      findFirst: async () => world.member,
      deleteMany: async (args: unknown) => {
        deleted.push(args);
        return { count: 1 };
      },
    },
  };
  const billing = {
    hasFeature: async () => world.planAllowsSso,
    assertPlanLimit: async () => {
      if (!world.seatsLeft) throw new ForbiddenException("Team member limit reached");
    },
  };
  const resolver = new SsoAccessResolver(prisma as never, billing as never, {
    deleteUser: (id: string) => cacheCleared.push(id),
  });
  (resolver as unknown as { logger: { log: () => void; error: () => void } }).logger = {
    log: () => {},
    error: () => {},
  };
  const database = {
    create: async ({ model, data }: { model: string; data: Record<string, unknown> }) => {
      created.push({ model, data });
      return { id: model === "user" ? "new-user" : "new-member", ...data };
    },
  };
  return { resolver, database, created, deleted, cacheCleared };
}

function signIn(claims: Record<string, unknown> = {}, email: string = "Ana@Example.com"): SSOUserResolutionInput {
  return {
    protocol: "oidc",
    providerId: "ws-org1",
    accountKey: { issuer: "https://idp.test", accountId: "sub-1" },
    providerUser: { email, emailVerified: false, name: "Ana Lima" },
    providerClaims: {},
    verifiedIdTokenClaims: claims,
    providerReference: { providerId: "ws-org1", source: { type: "persisted", recordId: "p1" }, authenticationConfigurationFingerprint: "f" },
  } as SSOUserResolutionInput;
}

describe("SsoAccessResolver", () => {
  it("links an existing admin to the user with that email", async () => {
    const { resolver, database } = setup();
    expect(await resolver.resolve(signIn(), { database } as never)).toEqual({
      action: "link",
      userId: "u1",
      profile: "preserve",
    });
  });

  it("refuses a provider id that is not a workspace's", async () => {
    const { resolver, database } = setup();
    const input = { ...signIn(), providerId: "okta" } as SSOUserResolutionInput;
    expect(await resolver.resolve(input, { database } as never)).toEqual({ action: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses a provider row that belongs to another workspace", async () => {
    const { resolver, database } = setup({
      provider: { domain: "example.com", domainVerified: true, organizationId: "org2" },
    });
    expect(await resolver.resolve(signIn(), { database } as never)).toEqual({ action: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses when the plan lacks SSO", async () => {
    const { resolver, database } = setup({ planAllowsSso: false });
    expect(await resolver.resolve(signIn(), { database } as never)).toEqual({ action: "reject", code: "SSO_NOT_ON_PLAN" });
  });

  it("creates a new user in the admin group, and their admin membership", async () => {
    const { resolver, database, created } = setup({
      user: null,
      member: null,
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    expect(await resolver.resolve(signIn({ groups: ["atrium"] }), { database } as never)).toEqual({
      action: "link",
      userId: "new-user",
      profile: "preserve",
    });
    expect(created[0]).toMatchObject({
      model: "user",
      data: { email: "ana@example.com", name: "Ana Lima", emailVerified: true },
    });
    expect(created[1]).toMatchObject({
      model: "member",
      data: { organizationId: "org1", userId: "new-user", role: "admin", ssoProvisioned: true },
    });
  });

  it("reads the group from UserInfo claims too", async () => {
    const { resolver, database } = setup({ member: null, settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" } });
    const input = { ...signIn(), providerClaims: { groups: ["atrium"] } } as SSOUserResolutionInput;
    expect(await resolver.resolve(input, { database } as never)).toMatchObject({ action: "link", userId: "u1" });
  });

  it("refuses a group member when the workspace has no seats left, and creates nothing", async () => {
    const { resolver, database, created } = setup({
      member: null,
      seatsLeft: false,
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    expect(await resolver.resolve(signIn({ groups: ["atrium"] }), { database } as never)).toEqual({
      action: "reject",
      code: "SSO_SEAT_LIMIT",
    });
    expect(created).toHaveLength(0);
  });

  it("removes a group-added admin who left the group once the request is over", async () => {
    const { resolver, database, deleted, cacheCleared } = setup({
      member: { id: "m1", role: "admin", ssoProvisioned: true, userId: "u1", organizationId: "org1" },
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    const result = await resolver.around(async () => {
      const decision = await resolver.resolve(signIn({ groups: [] }), { database } as never);
      // Not yet: Better Auth's transaction would roll it back with the refusal.
      expect(deleted).toHaveLength(0);
      return decision;
    });
    expect(result).toEqual({ action: "reject", code: "SSO_NOT_IN_GROUP" });
    expect(deleted).toEqual([{ where: { id: "m1", ssoProvisioned: true, role: "admin" } }]);
    expect(cacheCleared).toEqual(["u1"]);
  });
});
