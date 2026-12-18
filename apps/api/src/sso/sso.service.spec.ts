import { describe, expect, it, mock } from "bun:test";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { DiscoveryError } from "@better-auth/sso";
import type { HydratedOIDCConfig } from "@better-auth/sso";
import { SsoService } from "./sso.service";

const ISSUER = "https://idp.example.com";

const hydrated: HydratedOIDCConfig = {
  issuer: ISSUER,
  discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
  authorizationEndpoint: `${ISSUER}/authorize`,
  tokenEndpoint: `${ISSUER}/token`,
  jwksEndpoint: `${ISSUER}/jwks`,
  userInfoEndpoint: `${ISSUER}/userinfo`,
  tokenEndpointAuthentication: "client_secret_basic",
} as HydratedOIDCConfig;

type Row = {
  id: string;
  issuer: string;
  oidcConfig: string | null;
  domain: string;
  domainVerified: boolean;
} | null;

type Holder = { id: string; providerId: string; organizationId: string } | null;

function build(existing: Row = null, holder: Holder = null) {
  let provider: Row = existing;
  let settings: { requireSso: boolean; ssoAdminGroup: string | null; ssoGroupClaim: string } | null = null;
  const ops: string[] = [];
  const prisma = {
    ssoProvider: {
      findUnique: mock(async () => provider),
      // Another workspace's claim on the domain.
      findFirst: mock(async () => holder),
      upsert: mock(async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
        ops.push("provider.upsert");
        provider = provider
          ? ({ ...provider, ...args.update } as Row)
          : ({ domainVerified: false, ...(args.create as object) } as Row);
        return provider;
      }),
      updateMany: mock(async (args: { data: { domainVerified: boolean } }) => {
        if (provider) provider = { ...provider, ...args.data };
        return { count: 1 };
      }),
      deleteMany: mock(async (args: { where: Record<string, unknown> }) => {
        ops.push(`provider.delete ${JSON.stringify(args.where)}`);
        if (!args.where.id) provider = null;
        return { count: 1 };
      }),
    },
    account: {
      deleteMany: mock(async (args: { where: Record<string, unknown> }) => {
        ops.push(args.where.providerId === "ws-org1" ? "accounts.delete" : `accounts.delete ${JSON.stringify(args.where)}`);
        return { count: 1 };
      }),
    },
    systemSettings: {
      findUnique: mock(async () => settings),
      upsert: mock(async (args: { update: Record<string, unknown> }) => {
        settings = { requireSso: false, ssoAdminGroup: null, ssoGroupClaim: "groups", ...settings, ...args.update } as never;
        return settings;
      }),
      updateMany: mock(async (args: { data: Record<string, unknown> }) => {
        const where = (args as { where?: { organizationId?: string } }).where;
        ops.push(`settings.${Object.keys(args.data).join(",")}${where?.organizationId === "org1" ? "" : ` ${where?.organizationId}`}`);
        if (settings) settings = { ...settings, ...args.data } as never;
        return { count: 1 };
      }),
    },
    $transaction: mock(async (queries: Promise<unknown>[]) => Promise.all(queries)),
  };
  const config = {
    get: (key: string, fallback?: string) => (key === "API_URL" ? "https://api.atrium.test" : fallback),
    getOrThrow: () => "x".repeat(32),
  };
  const service = new SsoService(prisma as never, config as never);
  (service as unknown as { logger: Record<string, () => void> }).logger = { log: () => {}, warn: () => {} };
  const network = {
    discover: mock(async (): Promise<HydratedOIDCConfig> => hydrated),
    assertPublicHost: mock(async (): Promise<void> => undefined),
    resolveTxt: mock(async (): Promise<string[][]> => []),
  };
  service.network = network;
  return { service, prisma, network, ops, setSettings: (s: typeof settings) => (settings = s) };
}

const saved: Row = {
  id: "p1",
  issuer: ISSUER,
  oidcConfig: JSON.stringify({ issuer: ISSUER, clientId: "client-1", clientSecret: "old-secret" }),
  domain: "acme.com",
  domainVerified: true,
};

describe("SsoService", () => {
  it("shows the redirect URI to register before anything is set up", async () => {
    const { service } = build();
    expect(await service.getState("org1")).toEqual({
      redirectUri: "https://api.atrium.test/api/auth/sso/callback/ws-org1",
      provider: null,
      requireSso: false,
      adminGroup: null,
      groupClaim: "groups",
    });
  });

  it("saves a discovered provider for the workspace, unverified, and never returns the secret", async () => {
    const { service, prisma } = build();
    const state = await service.saveProvider("org1", "owner1", {
      issuer: `${ISSUER}/`,
      clientId: " client-1 ",
      clientSecret: "s3cret",
      domain: "@Acme.com",
    });
    const create = prisma.ssoProvider.upsert.mock.calls[0][0].create;
    expect(create).toMatchObject({
      providerId: "ws-org1",
      organizationId: "org1",
      userId: "owner1",
      issuer: ISSUER,
      domain: "acme.com",
      domainVerified: false,
    });
    expect(JSON.parse(create.oidcConfig as string)).toMatchObject({
      clientId: "client-1",
      clientSecret: "s3cret",
      pkce: true,
      tokenEndpoint: `${ISSUER}/token`,
      jwksEndpoint: `${ISSUER}/jwks`,
      scopes: ["openid", "email", "profile"],
    });
    expect(state.provider).toMatchObject({ issuer: ISSUER, clientId: "client-1", domain: "acme.com", domainVerified: false });
    expect(state.provider?.verification?.name).toBe("_atrium-verify.acme.com");
    expect(JSON.stringify(state)).not.toContain("s3cret");
  });

  it("requires a client secret for a new provider", async () => {
    const { service } = build();
    await expect(
      service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "c", domain: "acme.com" }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("keeps the saved secret when none is entered", async () => {
    const { service, prisma } = build(saved);
    await service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "client-1", domain: "acme.com" });
    const update = prisma.ssoProvider.upsert.mock.calls[0][0].update;
    expect(JSON.parse(update.oidcConfig as string).clientSecret).toBe("old-secret");
  });

  it("refuses a malformed domain and a non-https or private issuer", async () => {
    const { service, network } = build();
    const save = (issuer: string, domain: string) =>
      service.saveProvider("org1", "owner1", { issuer, clientId: "c", clientSecret: "s", domain });
    await expect(save(ISSUER, "not a domain")).rejects.toBeInstanceOf(BadRequestException);
    await expect(save("http://idp.example.com", "acme.com")).rejects.toBeInstanceOf(BadRequestException);
    network.assertPublicHost.mockImplementation(async () => {
      throw new Error("resolves to 10.0.0.5");
    });
    await expect(save("https://idp.internal", "acme.com")).rejects.toBeInstanceOf(BadRequestException);
    expect(network.discover).not.toHaveBeenCalled();
  });

  it("reports a provider that does not answer as OpenID Connect", async () => {
    const { service, network } = build();
    network.discover.mockImplementation(async () => {
      throw new DiscoveryError("discovery_not_found", "Discovery endpoint not found");
    });
    await expect(
      service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "c", clientSecret: "s", domain: "acme.com" }),
    ).rejects.toThrow("Could not read the provider's OpenID configuration");
  });

  it("explains a domain another workspace already uses", async () => {
    const { service, prisma } = build();
    prisma.$transaction.mockImplementation(async () => {
      throw Object.assign(new Error("Unique constraint"), { code: "P2002" });
    });
    await expect(
      service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "c", clientSecret: "s", domain: "acme.com" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe("a domain another workspace holds", () => {
    const other: Holder = { id: "p2", providerId: "ws-org2", organizationId: "org2" };
    const save = (service: SsoService) =>
      service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "c", clientSecret: "s", domain: "acme.com" });

    it("is refused with the TXT record that would prove it, and nothing is saved", async () => {
      const { service, prisma } = build(null, other);
      const err: unknown = await save(service).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect((err as Error).message).toContain("_atrium-verify.acme.com");
      expect((err as Error).message).toMatch(/atrium-verify=[0-9a-f]{32}/);
      expect(prisma.ssoProvider.upsert).not.toHaveBeenCalled();
    });

    it("is taken over, already verified, once this workspace's TXT record is there", async () => {
      const { service, network, ops } = build(null, other);
      const refused: unknown = await save(service).catch((e: unknown) => e);
      const value: string = /atrium-verify=[0-9a-f]{32}/.exec((refused as Error).message)?.[0] ?? "";
      network.resolveTxt.mockImplementation(async () => [[value]]);

      const state = await save(service);
      expect(state.provider).toMatchObject({ domain: "acme.com", domainVerified: true, verification: null });
      expect(ops).toEqual([
        'provider.delete {"id":"p2"}',
        'accounts.delete {"providerId":"ws-org2"}',
        "settings.requireSso org2",
        "provider.upsert",
        "settings.requireSso",
      ]);
    });
  });

  it("re-verifies a new domain and drops the requirement admins could no longer meet", async () => {
    const { service, prisma, ops } = build(saved);
    await service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "client-1", domain: "acme.io" });
    expect(prisma.ssoProvider.upsert.mock.calls[0][0].update).toMatchObject({ domain: "acme.io", domainVerified: false });
    expect(ops).toContain("settings.requireSso");
    expect(ops).not.toContain("accounts.delete");
  });

  it("unlinks people's provider accounts when the provider itself changes", async () => {
    const { service, ops } = build(saved);
    await service.saveProvider("org1", "owner1", { issuer: ISSUER, clientId: "client-2", domain: "acme.com" });
    expect(ops).toContain("accounts.delete");
    expect(ops).toContain("settings.requireSso");
  });

  it("keeps links and the requirement when only the secret changes", async () => {
    const { service, ops } = build(saved);
    await service.saveProvider("org1", "owner1", {
      issuer: ISSUER,
      clientId: "client-1",
      clientSecret: "rotated",
      domain: "acme.com",
    });
    expect(ops).toEqual(["provider.upsert"]);
  });

  describe("verifyDomain", () => {
    it("marks the domain verified once the TXT record is there", async () => {
      const { service, network } = build({ ...saved!, domainVerified: false });
      const record = (await service.getState("org1")).provider?.verification;
      network.resolveTxt.mockImplementation(async () => [[record?.value ?? ""]]);
      const state = await service.verifyDomain("org1");
      expect(network.resolveTxt).toHaveBeenCalledWith("_atrium-verify.acme.com");
      expect(state.provider?.domainVerified).toBe(true);
    });

    it("says what is missing while the record is not found", async () => {
      const { service, network } = build({ ...saved!, domainVerified: false });
      network.resolveTxt.mockImplementation(async () => {
        throw Object.assign(new Error("no data"), { code: "ENODATA" });
      });
      const state = await service.verifyDomain("org1");
      expect(state.provider?.domainVerified).toBe(false);
      expect(state.reason).toContain("_atrium-verify.acme.com");
    });

    it("needs a provider", async () => {
      const { service } = build();
      await expect(service.verifyDomain("org1")).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it("removes the provider, its links and the requirement together", async () => {
    const { service, ops } = build(saved);
    const state = await service.removeProvider("org1", "owner1");
    expect(ops).toEqual(['provider.delete {"organizationId":"org1"}', "accounts.delete", "settings.requireSso"]);
    expect(state.provider).toBeNull();
  });

  it("only requires SSO once the domain is verified", async () => {
    const unverified = build({ ...saved!, domainVerified: false });
    await expect(unverified.service.setRequirement("org1", "owner1", true)).rejects.toBeInstanceOf(BadRequestException);
    const verified = build(saved);
    expect((await verified.service.setRequirement("org1", "owner1", true)).requireSso).toBe(true);
    // Turning it off is always allowed.
    expect((await unverified.service.setRequirement("org1", "owner1", false)).requireSso).toBe(false);
  });

  it("saves the admin group rule, and an empty group turns it off", async () => {
    const { service } = build(saved);
    expect(await service.setGroupRule("org1", "owner1", " Atrium Staff ", "")).toMatchObject({
      adminGroup: "Atrium Staff",
      groupClaim: "groups",
    });
    expect((await service.setGroupRule("org1", "owner1", "  ", "roles")).adminGroup).toBeNull();
  });
});
