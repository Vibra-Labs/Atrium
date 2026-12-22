/**
 * Drives Better Auth's real Google sign-in routes against a real database,
 * with only Google's token endpoint stubbed: start at /sign-in/social, come
 * back through /callback/google with an id token Google would have issued.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll, afterEach } from "bun:test";
import { assertDisposableDatabase } from "./guard";
import { AuthService } from "../../src/auth/auth.service";
import { PrismaService } from "../../src/prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { MailService } from "../../src/mail/mail.service";
import type { BillingService } from "../../src/billing/billing.service";

const API = "http://localhost:3001";
const WEB = "http://localhost:3000";

let prisma: PrismaService;
let allowSignups: string | undefined;
let googleConfigured: boolean;

const config = {
  get: (key: string, fallback?: string) => {
    if (key === "ALLOW_SIGNUPS") return allowSignups;
    if (key === "WEB_URL") return WEB;
    if (key === "API_URL") return API;
    if (key === "GOOGLE_CLIENT_ID") return googleConfigured ? "test-client.apps.googleusercontent.com" : undefined;
    if (key === "GOOGLE_CLIENT_SECRET") return googleConfigured ? "test-secret" : undefined;
    return fallback;
  },
  getOrThrow: (key: string) => {
    if (key === "BETTER_AUTH_SECRET") return "x".repeat(32);
    throw new Error(`Missing ${key}`);
  },
} as unknown as ConfigService;

const mail = { send: async () => undefined } as unknown as MailService;
const billing = { initializeFreePlan: async () => undefined } as unknown as BillingService;

function makeAuth(): AuthService {
  return new AuthService(config, prisma, mail, billing, {} as never, {} as never, {} as never);
}

interface GoogleProfile {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  /** Set on Google Workspace accounts. */
  hd?: string;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

const realFetch: typeof fetch = globalThis.fetch;

/** Tokens Atrium asked Google to revoke. */
let revokedAtGoogle: string[] = [];

/**
 * Answers Google's token endpoint with an id token for `profile` (and a refresh
 * token, as Google sends on first consent), and records revocations; everything
 * else goes out as normal.
 */
function stubGoogle(profile: GoogleProfile, refreshToken?: string): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url: string = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
      revokedAtGoogle.push(new URLSearchParams(String(init?.body)).get("token") ?? "");
      return new Response("", { status: 200 });
    }
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const idToken: string = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
        iss: "https://accounts.google.com",
        aud: "test-client.apps.googleusercontent.com",
        ...profile,
      })}.c2ln`;
      return Response.json({
        access_token: "at",
        id_token: idToken,
        expires_in: 3600,
        token_type: "Bearer",
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;
}

function cookiesOf(res: Response): string {
  return (res.headers.getSetCookie?.() ?? []).map((c: string) => c.split(";")[0]).join("; ");
}

/** The whole redirect round trip. Returns where Better Auth sent the browser and whether it set a session. */
async function signInWithGoogle(
  service: AuthService,
): Promise<{ location: string; signedIn: boolean; cookie: string; authorizeUrl: string }> {
  const start: Response = await service.auth.handler(
    new Request(`${API}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: WEB },
      body: JSON.stringify({
        provider: "google",
        callbackURL: `${WEB}/dashboard`,
        newUserCallbackURL: `${WEB}/create-workspace`,
        errorCallbackURL: `${WEB}/login?via=google`,
      }),
    }),
  );
  expect(start.status).toBe(200);
  const { url } = (await start.json()) as { url: string };
  expect(url).toStartWith("https://accounts.google.com/");
  const state: string = new URL(url).searchParams.get("state") ?? "";

  const back: Response = await service.handleRequest(
    new Request(`${API}/api/auth/callback/google?code=test-code&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: cookiesOf(start) },
    }),
  );
  return {
    location: back.headers.get("location") ?? "",
    signedIn: cookiesOf(back).includes("session_token="),
    cookie: cookiesOf(back),
    authorizeUrl: url,
  };
}

beforeAll(async () => {
  assertDisposableDatabase();
  prisma = new PrismaService();
  await prisma.$connect();
});

beforeEach(async () => {
  await prisma.invitation.deleteMany({ where: {} });
  await prisma.member.deleteMany({ where: {} });
  await prisma.account.deleteMany({ where: {} });
  await prisma.session.deleteMany({ where: {} });
  await prisma.user.deleteMany({ where: {} });
  await prisma.organization.deleteMany({ where: {} });
  allowSignups = undefined;
  googleConfigured = true;
  revokedAtGoogle = [];
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

afterAll(async () => {
  await prisma?.$disconnect();
});

describe("Google sign-in", () => {
  it("is not registered without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET", async () => {
    googleConfigured = false;
    const res: Response = await makeAuth().auth.handler(
      new Request(`${API}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: WEB },
        body: JSON.stringify({ provider: "google", callbackURL: `${WEB}/dashboard` }),
      }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("signs up a new user, verified, and sends them to name their workspace", async () => {
    stubGoogle({ sub: "g-1", email: "new@example.test", email_verified: true, name: "New Person", hd: "example.test" }, "rt-1");
    const service: AuthService = makeAuth();
    const result = await signInWithGoogle(service);
    // Offline access, so Google hands over the refresh token the daily check uses.
    expect(new URL(result.authorizeUrl).searchParams.get("access_type")).toBe("offline");
    expect(result.signedIn).toBe(true);
    expect(result.location).toBe(`${WEB}/create-workspace`);
    const user = await prisma.user.findFirst({ where: { email: "new@example.test" }, include: { accounts: true } });
    expect(user?.emailVerified).toBe(true);
    expect(user?.accounts.map((a) => a.providerId)).toEqual(["google"]);
    // Only the refresh token is kept, and encrypted.
    const account = user!.accounts[0];
    expect(account).toMatchObject({ accessToken: null, idToken: null });
    expect(account.refreshToken).not.toBeNull();
    expect(account.refreshToken).not.toContain("rt-1");
    expect(await service.decryptProviderToken(account.refreshToken!)).toBe("rt-1");
  });

  it("signs an existing verified account in, linking Google to it", async () => {
    const existing = await prisma.user.create({
      data: { id: "u-existing", name: "Has Password", email: "known@example.test", emailVerified: true },
    });
    stubGoogle({ sub: "g-2", email: "known@example.test", email_verified: true, name: "Has Password", hd: "example.test" });
    const result = await signInWithGoogle(makeAuth());
    expect(result.signedIn).toBe(true);
    expect(result.location).toBe(`${WEB}/dashboard`);
    const accounts = await prisma.account.findMany({ where: { userId: existing.id } });
    expect(accounts.map((a) => a.providerId)).toEqual(["google"]);
    expect(accounts[0]).toMatchObject({ accessToken: null, idToken: null });
  });

  it("won't link a personal Google account on another domain, which may outlive the mailbox", async () => {
    await prisma.user.create({
      data: { id: "u-agency", name: "Alice", email: "alice@agency.test", emailVerified: true },
    });
    // Google still calls it verified after Alice has left the agency.
    stubGoogle({ sub: "g-5", email: "alice@agency.test", email_verified: true, name: "Former Alice" });
    const result = await signInWithGoogle(makeAuth());
    expect(result.signedIn).toBe(false);
    expect(result.location).toContain("error=");
    expect(await prisma.account.count({ where: { userId: "u-agency" } })).toBe(0);
  });

  it("starts a new account from a personal Google account on another domain with its email unconfirmed", async () => {
    stubGoogle({ sub: "g-6", email: "solo@agency.test", email_verified: true, name: "Solo" });
    const result = await signInWithGoogle(makeAuth());
    expect(result.signedIn).toBe(true);
    const user = await prisma.user.findFirst({ where: { email: "solo@agency.test" } });
    expect(user?.emailVerified).toBe(false);
  });

  it("keeps the first refresh token when a linked account signs in again without one", async () => {
    const service: AuthService = makeAuth();
    stubGoogle({ sub: "g-7", email: "again@gmail.com", email_verified: true, name: "Again" }, "rt-7");
    expect((await signInWithGoogle(service)).signedIn).toBe(true);
    // Google sends a refresh token only on first consent.
    stubGoogle({ sub: "g-7", email: "again@gmail.com", email_verified: true, name: "Again" });
    expect((await signInWithGoogle(service)).signedIn).toBe(true);
    const accounts = await prisma.account.findMany({ where: { accountId: "g-7" } });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({ accessToken: null, idToken: null });
    expect(await service.decryptProviderToken(accounts[0].refreshToken!)).toBe("rt-7");
  });

  it("revokes the grant at Google when the Google link is removed", async () => {
    const service: AuthService = makeAuth();
    stubGoogle({ sub: "g-8", email: "unlink@gmail.com", email_verified: true, name: "Unlink" }, "rt-8");
    const { cookie } = await signInWithGoogle(service);
    const user = await prisma.user.findFirstOrThrow({ where: { email: "unlink@gmail.com" } });
    const google = await prisma.account.findFirstOrThrow({ where: { userId: user.id, providerId: "google" } });
    // Another way in, or Better Auth refuses to remove the last one.
    await prisma.account.create({
      data: { id: "cred-8", userId: user.id, providerId: "credential", accountId: user.id, password: "hash" },
    });
    const res: Response = await service.auth.handler(
      new Request(`${API}/api/auth/unlink-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: WEB, Cookie: cookie },
        body: JSON.stringify({ accountId: google.id }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await prisma.account.count({ where: { userId: user.id, providerId: "google" } })).toBe(0);
    expect(revokedAtGoogle).toEqual(["rt-8"]);
  });

  it("ends the grant at Google when it refuses a sign-in, so the next one brings a refresh token", async () => {
    const service: AuthService = makeAuth();
    await prisma.user.create({
      data: { id: "u-later", name: "Later", email: "later@gmail.com", emailVerified: false },
    });
    stubGoogle({ sub: "g-9", email: "later@gmail.com", email_verified: true, name: "Later" }, "rt-refused");
    expect((await signInWithGoogle(service)).signedIn).toBe(false);
    expect(revokedAtGoogle).toEqual(["rt-refused"]);

    // Confirmed since: Google asks for consent again and hands over a new token.
    await prisma.user.update({ where: { id: "u-later" }, data: { emailVerified: true } });
    stubGoogle({ sub: "g-9", email: "later@gmail.com", email_verified: true, name: "Later" }, "rt-9");
    expect((await signInWithGoogle(service)).signedIn).toBe(true);
    const account = await prisma.account.findFirstOrThrow({ where: { userId: "u-later", providerId: "google" } });
    expect(await service.decryptProviderToken(account.refreshToken!)).toBe("rt-9");
    expect(revokedAtGoogle).toEqual(["rt-refused"]);
  });

  it("ends the grant at Google when a closed signup turns someone away", async () => {
    allowSignups = "false";
    stubGoogle({ sub: "g-10", email: "closed@gmail.com", email_verified: true, name: "Closed" }, "rt-10");
    expect((await signInWithGoogle(makeAuth())).signedIn).toBe(false);
    expect(revokedAtGoogle).toEqual(["rt-10"]);
  });

  it("won't link to an account whose email was never confirmed", async () => {
    // Someone could have registered this address without owning it.
    await prisma.user.create({
      data: { id: "u-unverified", name: "Squatter", email: "victim@example.test", emailVerified: false },
    });
    stubGoogle({ sub: "g-3", email: "victim@example.test", email_verified: true, name: "Victim" });
    const result = await signInWithGoogle(makeAuth());
    expect(result.signedIn).toBe(false);
    expect(result.location).toContain("error=");
    expect(await prisma.account.count({ where: { userId: "u-unverified" } })).toBe(0);
  });

  it("refuses a new Google user when signups are disabled", async () => {
    allowSignups = "false";
    stubGoogle({ sub: "g-4", email: "stranger@example.test", email_verified: true, name: "Stranger" });
    const result = await signInWithGoogle(makeAuth());
    expect(result.signedIn).toBe(false);
    // Back to the login page with a reason, not a JSON error on the API's address.
    expect(result.location).toStartWith(`${WEB}/login?via=google`);
    expect(result.location.toLowerCase()).toContain("error=signup_disabled");
    expect(await prisma.user.count({ where: { email: "stranger@example.test" } })).toBe(0);
  });
});
