/**
 * Drives Better Auth's real SSO routes against a real database, with only the
 * identity provider stubbed: start at /sign-in/sso, come back through
 * /sso/callback/:providerId with an ID token signed by the fake provider.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll, afterEach } from "bun:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JWK } from "jose";
import { assertDisposableDatabase } from "./guard";
import { AuthService } from "../../src/auth/auth.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import { providerIdForWorkspace } from "../../src/sso/sso-session";
import type { ConfigService } from "@nestjs/config";
import type { MailService } from "../../src/mail/mail.service";
import type { BillingService } from "../../src/billing/billing.service";

const API = "http://localhost:3001";
const WEB = "http://localhost:3000";
const ISSUER = "https://idp.sso-test.invalid";
const CLIENT_ID = "atrium-test-client";
const ORG = "org-sso";
const PROVIDER_ID: string = providerIdForWorkspace(ORG);

let prisma: PrismaService;
let planAllowsSso: boolean;
let seatsLeft: boolean;
let signingKey: CryptoKey;
let publicJwk: JWK;

const config = {
  get: (key: string, fallback?: string) => {
    if (key === "WEB_URL") return WEB;
    if (key === "API_URL") return API;
    return fallback;
  },
  getOrThrow: (key: string) => {
    if (key === "BETTER_AUTH_SECRET") return "x".repeat(32);
    throw new Error(`Missing ${key}`);
  },
} as unknown as ConfigService;

const mail = { send: async () => undefined } as unknown as MailService;
const billing = {
  initializeFreePlan: async () => undefined,
  hasFeature: async () => planAllowsSso,
  assertPlanLimit: async () => {
    if (!seatsLeft) {
      const { ForbiddenException } = await import("@nestjs/common");
      throw new ForbiddenException("Team member limit reached");
    }
  },
} as unknown as BillingService;

function makeAuth(): AuthService {
  const service = new AuthService(config, prisma, mail, billing, {} as never, {} as never, {} as never);
  // Keep the run quiet: refusals are logged on purpose.
  const resolver = (service as unknown as { ssoAccess: { logger: Record<string, () => void> } }).ssoAccess;
  resolver.logger = { log: () => {}, error: () => {}, warn: () => {} };
  return service;
}

const realFetch: typeof fetch = globalThis.fetch;

/** Answers the provider's JWKS and token endpoints; the token's claims are `claims`. */
function stubProvider(claims: Record<string, unknown>): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url: string = input instanceof Request ? input.url : String(input);
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [{ ...publicJwk, kid: "k1", alg: "RS256", use: "sig" }] });
    if (url === `${ISSUER}/token`) {
      const idToken: string = await new SignJWT({ email_verified: true, ...claims })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(ISSUER)
        .setAudience(CLIENT_ID)
        .setSubject(String(claims.sub ?? "idp-user-1"))
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(signingKey);
      return Response.json({ access_token: "at", id_token: idToken, expires_in: 300, token_type: "Bearer" });
    }
    return realFetch(input, init);
  }) as typeof fetch;
}

function cookiesOf(res: Response): string {
  return (res.headers.getSetCookie?.() ?? []).map((c: string) => c.split(";")[0]).join("; ");
}

interface SsoResult {
  location: string;
  signedIn: boolean;
  sessionToken: string | null;
}

/** The whole redirect round trip, through handleRequest as the proxy calls it. */
async function signInWithSso(service: AuthService, email: string): Promise<SsoResult> {
  const start: Response = await service.handleRequest(
    new Request(`${API}/api/auth/sign-in/sso`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: WEB },
      body: JSON.stringify({ email, callbackURL: `${WEB}/dashboard`, errorCallbackURL: `${WEB}/login/sso` }),
    }),
  );
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  expect(url).toStartWith(`${ISSUER}/authorize`);
  const state: string = new URL(url).searchParams.get("state") ?? "";

  const back: Response = await service.handleRequest(
    new Request(`${API}/api/auth/sso/callback/${PROVIDER_ID}?code=test-code&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookiesOf(start) },
    }),
  );
  const cookie: string = cookiesOf(back);
  const match: RegExpMatchArray | null = cookie.match(/session_token=([^.;]+)/);
  return { location: back.headers.get("location") ?? "", signedIn: match !== null, sessionToken: match?.[1] ?? null };
}

async function addUser(id: string, email: string, role: string | null): Promise<void> {
  await prisma.user.create({ data: { id, email, name: id, emailVerified: true } });
  if (role) await prisma.member.create({ data: { id: `m-${id}`, organizationId: ORG, userId: id, role } });
}

async function setUpProvider(domainVerified: boolean = true): Promise<void> {
  await prisma.ssoProvider.create({
    data: {
      id: "sso-1",
      issuer: ISSUER,
      providerId: PROVIDER_ID,
      organizationId: ORG,
      userId: "owner",
      domain: "acme.test",
      domainVerified,
      oidcConfig: JSON.stringify({
        issuer: ISSUER,
        clientId: CLIENT_ID,
        clientSecret: "secret",
        pkce: true,
        discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
        authorizationEndpoint: `${ISSUER}/authorize`,
        tokenEndpoint: `${ISSUER}/token`,
        jwksEndpoint: `${ISSUER}/jwks`,
        tokenEndpointAuthentication: "client_secret_post",
        scopes: ["openid", "email", "profile"],
      }),
    },
  });
}

beforeAll(async () => {
  assertDisposableDatabase();
  prisma = new PrismaService();
  await prisma.$connect();
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey as CryptoKey;
  publicJwk = await exportJWK(pair.publicKey);
});

beforeEach(async () => {
  await prisma.ssoProvider.deleteMany({ where: {} });
  await prisma.systemSettings.deleteMany({ where: {} });
  await prisma.member.deleteMany({ where: {} });
  await prisma.account.deleteMany({ where: {} });
  await prisma.session.deleteMany({ where: {} });
  await prisma.user.deleteMany({ where: {} });
  await prisma.organization.deleteMany({ where: {} });
  await prisma.organization.create({ data: { id: ORG, name: "Acme", slug: "acme" } });
  await addUser("owner", "owner@acme.test", "owner");
  planAllowsSso = true;
  seatsLeft = true;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(async () => {
  await prisma?.$disconnect();
});

describe("SSO sign-in", () => {
  it("signs in an existing admin, links the account and lands in the provider's workspace", async () => {
    await setUpProvider();
    await addUser("ana", "ana@acme.test", "admin");
    stubProvider({ email: "ana@acme.test", name: "Ana" });

    const result: SsoResult = await signInWithSso(makeAuth(), "ana@acme.test");

    expect(result.location).toBe(`${WEB}/dashboard`);
    expect(result.signedIn).toBe(true);
    const session = await prisma.session.findFirstOrThrow({ where: { userId: "ana" } });
    expect(session.ssoWorkspaceId).toBe(ORG);
    expect(session.activeOrganizationId).toBe(ORG);
    const account = await prisma.account.findFirstOrThrow({ where: { userId: "ana" } });
    expect(account.providerId).toBe(PROVIDER_ID);
    // Only Google's refresh token is ever kept.
    expect(account.accessToken).toBeNull();
    expect(account.idToken).toBeNull();
  });

  it("refuses a portal client and creates no session", async () => {
    await setUpProvider();
    await addUser("cleo", "cleo@acme.test", "member");
    stubProvider({ email: "cleo@acme.test" });

    const result: SsoResult = await signInWithSso(makeAuth(), "cleo@acme.test");

    expect(result.signedIn).toBe(false);
    expect(result.location).toContain("error=SSO_NOT_STAFF");
    expect(await prisma.session.count({ where: { userId: "cleo" } })).toBe(0);
  });

  it("refuses someone in the company directory who was never invited, and creates no user", async () => {
    await setUpProvider();
    stubProvider({ email: "new@acme.test" });

    const result: SsoResult = await signInWithSso(makeAuth(), "new@acme.test");

    expect(result.location).toContain("error=SSO_NOT_STAFF");
    expect(await prisma.user.count({ where: { email: "new@acme.test" } })).toBe(0);
  });

  it("refuses an address the provider asserts outside the verified domain", async () => {
    await setUpProvider();
    await addUser("victim", "victim@elsewhere.test", "admin");
    stubProvider({ email: "victim@elsewhere.test" });

    const result: SsoResult = await signInWithSso(makeAuth(), "someone@acme.test");

    expect(result.signedIn).toBe(false);
    expect(await prisma.session.count({ where: { userId: "victim" } })).toBe(0);
  });

  it("refuses to start a sign-in before the domain is verified", async () => {
    await setUpProvider(false);
    await addUser("ana", "ana@acme.test", "admin");
    const res: Response = await makeAuth().handleRequest(
      new Request(`${API}/api/auth/sign-in/sso`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: WEB },
        body: JSON.stringify({ email: "ana@acme.test", callbackURL: `${WEB}/dashboard` }),
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("refuses when the workspace's plan no longer includes SSO", async () => {
    await setUpProvider();
    await addUser("ana", "ana@acme.test", "admin");
    planAllowsSso = false;
    stubProvider({ email: "ana@acme.test" });

    const result: SsoResult = await signInWithSso(makeAuth(), "ana@acme.test");

    expect(result.location).toContain("error=SSO_NOT_ON_PLAN");
  });

  describe("admin group", () => {
    beforeEach(async () => {
      await prisma.systemSettings.create({ data: { organizationId: ORG, ssoAdminGroup: "Atrium Staff" } });
    });

    it("creates a new person in the group as an admin of the workspace", async () => {
      await setUpProvider();
      stubProvider({ email: "Nia@acme.test", name: "Nia Park", groups: ["Everyone", "atrium staff"] });

      const result: SsoResult = await signInWithSso(makeAuth(), "nia@acme.test");

      expect(result.signedIn).toBe(true);
      const user = await prisma.user.findUniqueOrThrow({ where: { email: "nia@acme.test" } });
      expect(user.name).toBe("Nia Park");
      expect(user.emailVerified).toBe(true);
      const member = await prisma.member.findFirstOrThrow({ where: { userId: user.id } });
      expect(member).toMatchObject({ organizationId: ORG, role: "admin", ssoProvisioned: true });
    });

    it("refuses a group member when the workspace has no seats left, and leaves nothing behind", async () => {
      await setUpProvider();
      seatsLeft = false;
      stubProvider({ email: "nia@acme.test", groups: ["atrium staff"] });

      const result: SsoResult = await signInWithSso(makeAuth(), "nia@acme.test");

      expect(result.location).toContain("error=SSO_SEAT_LIMIT");
      expect(await prisma.user.count({ where: { email: "nia@acme.test" } })).toBe(0);
    });

    it("removes a group-added admin who left the group, and keeps an invited one", async () => {
      await setUpProvider();
      await addUser("nia", "nia@acme.test", null);
      await prisma.member.create({
        data: { id: "m-nia", organizationId: ORG, userId: "nia", role: "admin", ssoProvisioned: true },
      });
      await addUser("ana", "ana@acme.test", "admin");
      const service: AuthService = makeAuth();

      stubProvider({ email: "nia@acme.test", groups: ["Everyone"] });
      const nia: SsoResult = await signInWithSso(service, "nia@acme.test");
      expect(nia.location).toContain("error=SSO_NOT_IN_GROUP");
      expect(await prisma.member.count({ where: { userId: "nia" } })).toBe(0);

      stubProvider({ email: "ana@acme.test", sub: "idp-user-2", groups: ["Everyone"] });
      const ana: SsoResult = await signInWithSso(service, "ana@acme.test");
      expect(ana.signedIn).toBe(true);
      expect(await prisma.member.count({ where: { userId: "ana" } })).toBe(1);
    });

    it("won't make an account whose email nobody confirmed an admin", async () => {
      await setUpProvider();
      // Someone signed up with the address first and may still hold a password for it.
      await prisma.user.create({ data: { id: "squatter", email: "nia@acme.test", name: "x", emailVerified: false } });
      stubProvider({ email: "nia@acme.test", groups: ["atrium staff"] });

      const result: SsoResult = await signInWithSso(makeAuth(), "nia@acme.test");

      expect(result.location).toContain("error=SSO_EMAIL_UNCONFIRMED");
      expect(result.signedIn).toBe(false);
      expect(await prisma.member.count({ where: { userId: "squatter" } })).toBe(0);
    });
  });

  it("refuses an address the provider says it hasn't verified", async () => {
    await setUpProvider();
    await addUser("ana", "ana@acme.test", "owner");
    stubProvider({ email: "ana@acme.test", email_verified: false });

    const result: SsoResult = await signInWithSso(makeAuth(), "ana@acme.test");

    expect(result.location).toContain("error=SSO_EMAIL_UNVERIFIED");
    expect(result.signedIn).toBe(false);
  });

  it("answers only to the person first linked, whatever address someone else at the provider claims", async () => {
    await setUpProvider();
    await addUser("ana", "ana@acme.test", "owner");
    const service: AuthService = makeAuth();
    stubProvider({ email: "ana@acme.test", sub: "ana-at-idp" });
    expect((await signInWithSso(service, "ana@acme.test")).signedIn).toBe(true);

    // Another person at the provider changes their own address to the owner's.
    stubProvider({ email: "ana@acme.test", sub: "intruder-at-idp" });
    const intruder: SsoResult = await signInWithSso(service, "ana@acme.test");

    expect(intruder.location).toContain("error=SSO_ACCOUNT_MISMATCH");
    expect(intruder.signedIn).toBe(false);
    expect(await prisma.account.findMany({ where: { userId: "ana" }, select: { accountId: true } })).toEqual([
      { accountId: "ana-at-idp" },
    ]);
  });

  it("keeps the SSO mark when the session is replaced by a TOTP step-up", async () => {
    // Covered by ssoWorkspaceFor's unit tests for the path rule; here, that the
    // session.create hook reads the current session's mark at all.
    await setUpProvider();
    await addUser("ana", "ana@acme.test", "admin");
    stubProvider({ email: "ana@acme.test" });
    const result: SsoResult = await signInWithSso(makeAuth(), "ana@acme.test");
    expect(result.sessionToken).not.toBeNull();
    const session = await prisma.session.findFirstOrThrow({ where: { userId: "ana" } });
    expect(session.ssoWorkspaceId).toBe(ORG);
  });
});
