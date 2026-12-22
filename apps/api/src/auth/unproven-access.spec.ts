import { describe, expect, it, mock } from "bun:test";
import { credentialsResetLocation, firstProofErrorUrl, revokeUnprovenAccess } from "./unproven-access";
import type { UnprovenAccessClient } from "./unproven-access";

describe("revokeUnprovenAccess", () => {
  const count = (n: number) => mock((_args: unknown) => Promise.resolve({ count: n }));

  function fakePrisma() {
    return {
      account: { deleteMany: count(1) },
      session: { deleteMany: count(2) },
      passkey: { deleteMany: count(1) },
      twoFactor: { deleteMany: count(1) },
      user: { update: mock((_args: unknown) => Promise.resolve({})) },
      apiKey: { updateMany: count(3) },
      mcpGrant: { deleteMany: count(1) },
      mcpPendingGrant: { deleteMany: count(0) },
      oauthAccessToken: { deleteMany: count(2) },
      oauthRefreshToken: { deleteMany: count(1) },
      pushSubscription: { deleteMany: count(1) },
      $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
  }

  it("removes every credential and other session in one transaction, keeping the new session", async () => {
    const prisma = fakePrisma();

    const revoked = await revokeUnprovenAccess(prisma as unknown as UnprovenAccessClient, "u-1", {
      sessionToken: "new-token",
      password: false,
      googleId: null,
    });

    expect(prisma.account.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", providerId: "credential" } });
    // A Google account Google couldn't vouch for may belong to whoever had the address before.
    expect(prisma.account.deleteMany.mock.calls[1][0]).toEqual({ where: { userId: "u-1", providerId: { not: "credential" } } });
    expect(prisma.session.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", token: { not: "new-token" } } });
    expect(prisma.passkey.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.twoFactor.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.user.update.mock.calls[0][0]).toEqual({ where: { id: "u-1" }, data: { twoFactorEnabled: false } });
    const apiKeys = prisma.apiKey.updateMany.mock.calls[0][0] as { where: unknown; data: { revokedAt: unknown } };
    expect(apiKeys.where).toEqual({ userId: "u-1", revokedAt: null });
    expect(apiKeys.data.revokedAt).toBeInstanceOf(Date);
    expect(prisma.mcpGrant.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.mcpPendingGrant.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.oauthAccessToken.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.oauthRefreshToken.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.pushSubscription.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual({
      passwords: 1,
      socialLinks: 1,
      sessions: 2,
      passkeys: 1,
      twoFactor: 1,
      apiKeys: 3,
      mcpGrants: 1,
      oauthTokens: 3,
    });
  });

  it("can keep the password just set and revoke every session, for a password reset", async () => {
    const prisma = fakePrisma();

    await revokeUnprovenAccess(prisma as unknown as UnprovenAccessClient, "u-1", {
      sessionToken: null,
      password: true,
      googleId: null,
    });

    // Matches no row: the password the reset just set stays.
    expect(prisma.account.deleteMany.mock.calls[0][0]).toEqual({ where: { id: { in: [] } } });
    expect(prisma.account.deleteMany.mock.calls[1][0]).toEqual({ where: { userId: "u-1", providerId: { not: "credential" } } });
    expect(prisma.session.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.passkey.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.twoFactor.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.apiKey.updateMany).toHaveBeenCalled();
    expect(prisma.mcpGrant.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1" } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("keeps the Google account that did the proving, and only that one", async () => {
    const prisma = fakePrisma();

    await revokeUnprovenAccess(prisma as unknown as UnprovenAccessClient, "u-1", {
      sessionToken: "new-token",
      password: false,
      googleId: "g-1",
    });

    expect(prisma.account.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", providerId: "credential" } });
    expect(prisma.account.deleteMany.mock.calls[1][0]).toEqual({
      where: { userId: "u-1", providerId: { not: "credential" }, NOT: { providerId: "google", accountId: "g-1" } },
    });
  });
});

describe("firstProofErrorUrl", () => {
  const base: string = "https://api.example.com";

  it("sends a magic link to its error callback, else its callback, else the root", () => {
    expect(
      firstProofErrorUrl("/magic-link/verify", { callbackURL: "https://app.example.com/portal", errorCallbackURL: "https://app.example.com/login" }, base),
    ).toBe("https://app.example.com/login?error=EMAIL_PROOF_FAILED");
    expect(firstProofErrorUrl("/magic-link/verify", { callbackURL: "https://app.example.com/portal" }, base)).toBe(
      "https://app.example.com/portal?error=EMAIL_PROOF_FAILED",
    );
    expect(firstProofErrorUrl("/magic-link/verify", {}, base)).toBe("https://api.example.com/?error=EMAIL_PROOF_FAILED");
  });

  it("sends a verify-email link to its callback, and asks for no redirect without one", () => {
    expect(firstProofErrorUrl("/verify-email", { callbackURL: "https://app.example.com/accept-invite?id=inv-1" }, base)).toBe(
      "https://app.example.com/accept-invite?id=inv-1&error=EMAIL_PROOF_FAILED",
    );
    expect(firstProofErrorUrl("/verify-email", {}, base)).toBeNull();
  });
});

describe("credentialsResetLocation", () => {
  const web: string = "https://app.example.com";

  it("marks a redirect back to the web app", () => {
    expect(credentialsResetLocation("https://app.example.com/accept-invite?id=inv-1", web)).toBe(
      "https://app.example.com/accept-invite?id=inv-1&credentialsReset=1",
    );
    expect(credentialsResetLocation("https://app.example.com/dashboard", web)).toBe(
      "https://app.example.com/dashboard?credentialsReset=1",
    );
    expect(credentialsResetLocation("/dashboard", web)).toBe("/dashboard?credentialsReset=1");
  });

  it("leaves other sites, error redirects and missing locations alone", () => {
    expect(credentialsResetLocation("https://evil.example/dashboard", web)).toBeNull();
    expect(credentialsResetLocation("//evil.example/dashboard", web)).toBeNull();
    expect(credentialsResetLocation("https://app.example.com/dashboard?error=INVALID_TOKEN", web)).toBeNull();
    expect(credentialsResetLocation(null, web)).toBeNull();
    expect(credentialsResetLocation(undefined, web)).toBeNull();
  });

  it.each([
    ["/.//evil.com"],
    ["/a/..//evil.com"],
    ["/\\evil.com"],
    ["/\\/evil.com"],
    ["\\\\evil.com"],
    ["//evil.com"],
    ["/\t/evil.com"],
    ["/\n/evil.com"],
    ["https://app.example.com/.//evil.com\\x"],
    ["dashboard"],
    ["https://app.example.com.evil.com/dashboard"],
  ])("never turns %j into a redirect off the site", (location: string) => {
    expect(credentialsResetLocation(location, web)).toBeNull();
  });

  it("keeps the location as given, adding only the flag before any fragment", () => {
    expect(credentialsResetLocation("https://app.example.com/a/./b?x=1#top", web)).toBe(
      "https://app.example.com/a/./b?x=1&credentialsReset=1#top",
    );
    expect(credentialsResetLocation("/portal#files", web)).toBe("/portal?credentialsReset=1#files");
  });
});
