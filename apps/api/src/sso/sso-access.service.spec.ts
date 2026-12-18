import { describe, expect, it } from "bun:test";
import { ForbiddenException } from "@nestjs/common";
import type { SSOUserResolution, SSOUserResolutionInput } from "@better-auth/sso";
import { SsoAccessResolver } from "./sso-access.service";

interface World {
  provider: { domain: string; domainVerified: boolean; organizationId: string } | null;
  settings: { ssoAdminGroup: string | null; ssoGroupClaim: string } | null;
  user: { id: string; emailVerified: boolean } | null;
  member: { id: string; role: string; ssoProvisioned: boolean; userId?: string; organizationId?: string } | null;
  account: { accountId: string } | null;
  planAllowsSso: boolean;
  seatsLeft: boolean;
}

interface FindOneArgs {
  model: string;
  where: { field: string; value: unknown }[];
}

const CALLBACK: string = "/api/auth/sso/callback/ws-org1";

function setup(overrides: Partial<World> = {}) {
  const world: World = {
    provider: { domain: "example.com", domainVerified: true, organizationId: "org1" },
    settings: { ssoAdminGroup: null, ssoGroupClaim: "groups" },
    user: { id: "u1", emailVerified: true },
    member: { id: "m1", role: "admin", ssoProvisioned: false, userId: "u1", organizationId: "org1" },
    account: null,
    planAllowsSso: true,
    seatsLeft: true,
    ...overrides,
  };
  const created: { model: string; data: Record<string, unknown> }[] = [];
  const found: FindOneArgs[] = [];
  const deleted: unknown[] = [];
  const cacheCleared: string[] = [];
  const workspaceLookups: string[] = [];
  // Only what is read before Better Auth's transaction, and the removal after it.
  const prisma = {
    ssoProvider: {
      findUnique: async () => {
        workspaceLookups.push("provider");
        return world.provider;
      },
    },
    systemSettings: { findUnique: async () => world.settings },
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
  // The plugin's transaction: everything about the person is read through it.
  const database = {
    findOne: async (args: FindOneArgs) => {
      found.push(args);
      if (args.model === "user") return world.user;
      if (args.model === "member") return world.member;
      if (args.model === "account") return world.account;
      return null;
    },
    create: async ({ model, data }: { model: string; data: Record<string, unknown> }) => {
      created.push({ model, data });
      return { id: model === "user" ? "new-user" : "new-member", ...data };
    },
  };
  /** One SSO callback request, as AuthService.handleRequest runs it. */
  const callback = (input: SSOUserResolutionInput, path: string = CALLBACK): Promise<SSOUserResolution> =>
    resolver.around(() => resolver.resolve(input, { database } as never), path);
  return { resolver, database, callback, created, found, deleted, cacheCleared, workspaceLookups };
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
    const { callback } = setup();
    expect(await callback(signIn())).toEqual({ action: "link", userId: "u1", profile: "preserve" });
  });

  it("reads the person only through Better Auth's transaction", async () => {
    const { callback, found } = setup();
    await callback(signIn());
    expect(found).toEqual([
      { model: "user", where: [{ field: "email", value: "ana@example.com" }] },
      {
        model: "member",
        where: [
          { field: "organizationId", value: "org1" },
          { field: "userId", value: "u1" },
        ],
      },
      {
        model: "account",
        where: [
          { field: "userId", value: "u1" },
          { field: "providerId", value: "ws-org1" },
        ],
      },
    ]);
  });

  it("loads the workspace only for an SSO callback", async () => {
    const { resolver, workspaceLookups } = setup();
    await resolver.around(async () => "done", "/api/auth/get-session");
    expect(workspaceLookups).toHaveLength(0);
  });

  it("fails rather than guess when the workspace was not loaded first", async () => {
    const { resolver, database } = setup();
    await expect(resolver.resolve(signIn(), { database } as never)).rejects.toThrow();
  });

  it("refuses a provider id that is not a workspace's", async () => {
    const { callback } = setup();
    const input = { ...signIn(), providerId: "okta" } as SSOUserResolutionInput;
    expect(await callback(input, "/api/auth/sso/callback/okta")).toEqual({ action: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses a provider row that belongs to another workspace", async () => {
    const { callback } = setup({ provider: { domain: "example.com", domainVerified: true, organizationId: "org2" } });
    expect(await callback(signIn())).toEqual({ action: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses when the plan lacks SSO", async () => {
    const { callback } = setup({ planAllowsSso: false });
    expect(await callback(signIn())).toEqual({ action: "reject", code: "SSO_NOT_ON_PLAN" });
  });

  it("refuses an address the provider hasn't verified", async () => {
    const { callback } = setup();
    expect(await callback(signIn({ email_verified: false }))).toEqual({ action: "reject", code: "SSO_EMAIL_UNVERIFIED" });
  });

  it("refuses another person at the provider claiming an already-linked account", async () => {
    const { callback } = setup({ account: { accountId: "someone-else" } });
    expect(await callback(signIn())).toEqual({ action: "reject", code: "SSO_ACCOUNT_MISMATCH" });
  });

  it("creates a new user in the admin group, and their admin membership", async () => {
    const { callback, created } = setup({
      user: null,
      member: null,
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    expect(await callback(signIn({ groups: ["atrium"] }))).toEqual({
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
    const { callback } = setup({ member: null, settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" } });
    const input = { ...signIn(), providerClaims: { groups: ["atrium"] } } as SSOUserResolutionInput;
    expect(await callback(input)).toMatchObject({ action: "link", userId: "u1" });
  });

  it("won't add an account with an unconfirmed email through the group", async () => {
    const { callback, created } = setup({
      user: { id: "u1", emailVerified: false },
      member: null,
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    expect(await callback(signIn({ groups: ["atrium"] }))).toEqual({ action: "reject", code: "SSO_EMAIL_UNCONFIRMED" });
    expect(created).toHaveLength(0);
  });

  it("refuses a group member when the workspace has no seats left, and creates nothing", async () => {
    const { callback, created } = setup({
      member: null,
      seatsLeft: false,
      settings: { ssoAdminGroup: "atrium", ssoGroupClaim: "groups" },
    });
    expect(await callback(signIn({ groups: ["atrium"] }))).toEqual({ action: "reject", code: "SSO_SEAT_LIMIT" });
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
    }, CALLBACK);
    expect(result).toEqual({ action: "reject", code: "SSO_NOT_IN_GROUP" });
    expect(deleted).toEqual([{ where: { id: "m1", ssoProvisioned: true, role: "admin" } }]);
    expect(cacheCleared).toEqual(["u1"]);
  });
});
