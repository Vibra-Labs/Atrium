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

function makeAuth(db: PrismaService = prisma): AuthService {
  return new AuthService(config, db, mail, billing, {} as never, {} as never, {} as never);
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
      data: { id: "u-later", name: "Later", email: "later@agency.test", emailVerified: true },
    });
    stubGoogle({ sub: "g-9", email: "later@agency.test", email_verified: true, name: "Later" }, "rt-refused");
    expect((await signInWithGoogle(service)).signedIn).toBe(false);
    expect(revokedAtGoogle).toEqual(["rt-refused"]);

    // On Google Workspace since: Google asks for consent again and hands over a new token.
    stubGoogle({ sub: "g-9", email: "later@agency.test", email_verified: true, name: "Later", hd: "agency.test" }, "rt-9");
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

  describe("on an account whose email was never confirmed", () => {
    const PASSWORD = "squatter-password-1";

    /** Someone registers the address with a password, and stays signed in. */
    async function squat(service: AuthService, email: string): Promise<{ userId: string; cookie: string }> {
      const res: Response = await service.handleRequest(
        new Request(`${API}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: WEB },
          body: JSON.stringify({ name: "Squatter", email, password: PASSWORD }),
        }),
      );
      expect(res.status).toBe(200);
      const user = await prisma.user.findFirstOrThrow({ where: { email } });
      expect(user.emailVerified).toBe(false);
      await prisma.user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } });
      await prisma.twoFactor.create({ data: { id: `tf-${user.id}`, userId: user.id, secret: "s", backupCodes: "b" } });
      return { userId: user.id, cookie: cookiesOf(res) };
    }

    async function passwordSignIn(service: AuthService, email: string): Promise<number> {
      const res: Response = await service.handleRequest(
        new Request(`${API}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: WEB },
          body: JSON.stringify({ email, password: PASSWORD }),
        }),
      );
      return res.status;
    }

    async function sessionUser(service: AuthService, cookie: string): Promise<string | null> {
      const res: Response = await service.handleRequest(
        new Request(`${API}/api/auth/get-session`, { headers: { Cookie: cookie } }),
      );
      return ((await res.json()) as { user?: { id: string } } | null)?.user?.id ?? null;
    }

    it("lets Google win: links it, confirms the email and removes every earlier way in", async () => {
      const service: AuthService = makeAuth();
      const { userId, cookie } = await squat(service, "victim@gmail.com");
      expect(await sessionUser(service, cookie)).toBe(userId);

      stubGoogle({ sub: "g-3", email: "victim@gmail.com", email_verified: true, name: "Victim" }, "rt-3");
      const result = await signInWithGoogle(service);

      expect(result.signedIn).toBe(true);
      // The landing page explains why the password is gone.
      expect(result.location).toBe(`${WEB}/dashboard?credentialsReset=1`);
      expect(await sessionUser(service, result.cookie)).toBe(userId);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
        include: { accounts: true, sessions: true },
      });
      expect(user).toMatchObject({ emailVerified: true, twoFactorEnabled: false });
      expect(user.accounts.map((a) => [a.providerId, a.accountId])).toEqual([["google", "g-3"]]);
      expect(user.sessions).toHaveLength(1);
      expect(await prisma.twoFactor.count({ where: { userId } })).toBe(0);
      expect(await sessionUser(service, cookie)).toBeNull();
      expect(await passwordSignIn(service, "victim@gmail.com")).toBe(401);
      expect(revokedAtGoogle).toEqual([]);

      // A second sign-in is an ordinary one.
      expect((await signInWithGoogle(service)).location).toBe(`${WEB}/dashboard`);
    });

    it("removes them too when the page posts Google's id token instead of redirecting", async () => {
      const service: AuthService = makeAuth();
      const { userId, cookie } = await squat(service, "token@gmail.com");
      const context = await service.auth.$context;
      const google = context.socialProviders.find((p: { id: string }) => p.id === "google")!;
      // Stands in for checking the signature against Google's keys.
      google.options = { ...google.options, verifyIdToken: async () => true };
      const idToken: string = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
        sub: "g-11", email: "token@gmail.com", email_verified: true, name: "Token",
      })}.c2ln`;
      const res: Response = await service.handleRequest(
        new Request(`${API}/api/auth/sign-in/social`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: WEB },
          body: JSON.stringify({ provider: "google", idToken: { token: idToken } }),
        }),
      );
      expect(res.status).toBe(200);
      expect(await prisma.account.findMany({ where: { userId }, select: { providerId: true } })).toEqual([{ providerId: "google" }]);
      expect(await sessionUser(service, cookie)).toBeNull();
      expect(await passwordSignIn(service, "token@gmail.com")).toBe(401);
    });

    it("still refuses a personal Google account on another domain, and leaves the account alone", async () => {
      const service: AuthService = makeAuth();
      const { userId, cookie } = await squat(service, "solo@agency.test");
      stubGoogle({ sub: "g-12", email: "solo@agency.test", email_verified: true, name: "Solo" });
      const result = await signInWithGoogle(service);
      expect(result.signedIn).toBe(false);
      expect(result.location.toLowerCase()).toContain("error=account_not_linked");
      expect(await sessionUser(service, cookie)).toBe(userId);
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { accounts: true } });
      expect(user.emailVerified).toBe(false);
      expect(user.accounts.map((a) => a.providerId)).toEqual(["credential"]);
    });

    it("signs nobody in and leaves the email unconfirmed when the clean-up fails, and a retry finishes it", async () => {
      let dbDown: boolean = false;
      // Fails only the clean-up, the one caller that passes a list of operations.
      const flaky: PrismaService = new Proxy(prisma, {
        get(target: PrismaService, key: string | symbol): unknown {
          const value: unknown = Reflect.get(target, key);
          if (key !== "$transaction") return value;
          return (work: unknown, options?: never): unknown =>
            dbDown && Array.isArray(work) ? Promise.reject(new Error("db down")) : target.$transaction(work as never, options);
        },
      });
      const service: AuthService = makeAuth(flaky);
      const { userId } = await squat(service, "retry@gmail.com");
      stubGoogle({ sub: "g-13", email: "retry@gmail.com", email_verified: true, name: "Retry" });
      dbDown = true;
      const failed = await signInWithGoogle(service);
      dbDown = false;
      expect(failed.location).toStartWith(`${WEB}/login?via=google&error=EMAIL_PROOF_FAILED`);
      expect(await sessionUser(service, failed.cookie)).toBeNull();
      expect((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerified).toBe(false);

      expect((await signInWithGoogle(service)).signedIn).toBe(true);
      expect(await prisma.account.findMany({ where: { userId }, select: { providerId: true } })).toEqual([{ providerId: "google" }]);
      expect(await passwordSignIn(service, "retry@gmail.com")).toBe(401);
    });

    it("never confirms the email with the old password still working, even when the sign-in breaks right after", async () => {
      let dbDown: boolean = false;
      const flaky: PrismaService = new Proxy(prisma, {
        get(target: PrismaService, key: string | symbol): unknown {
          if (key === "session" && dbDown) {
            return new Proxy(target.session, {
              get: (sessions: typeof target.session, method: string | symbol): unknown =>
                method === "create" ? () => Promise.reject(new Error("db down")) : Reflect.get(sessions, method),
            });
          }
          return Reflect.get(target, key);
        },
      });
      const service: AuthService = makeAuth(flaky);
      const { userId, cookie } = await squat(service, "crash@gmail.com");
      await prisma.pushSubscription.create({
        data: { userId, organizationId: "org-x", endpoint: "https://push.example.test/squatter", p256dh: "k", auth: "a" },
      });
      stubGoogle({ sub: "g-14", email: "crash@gmail.com", email_verified: true, name: "Crash" });
      dbDown = true;
      const failed = await signInWithGoogle(service).catch(() => null);
      dbDown = false;
      expect(failed?.signedIn ?? false).toBe(false);

      expect((await signInWithGoogle(service)).signedIn).toBe(true);
      expect(await passwordSignIn(service, "crash@gmail.com")).toBe(401);
      expect(await sessionUser(service, cookie)).toBeNull();
      expect(await prisma.pushSubscription.count({ where: { userId } })).toBe(0);
    });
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
