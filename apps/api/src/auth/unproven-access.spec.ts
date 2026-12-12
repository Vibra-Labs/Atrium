import { describe, expect, it, mock } from "bun:test";
import { firstProofErrorUrl, revokeUnprovenAccess } from "./unproven-access";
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
      $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
  }

  it("removes every credential and other session in one transaction, keeping the new session", async () => {
    const prisma = fakePrisma();

    const revoked = await revokeUnprovenAccess(prisma as unknown as UnprovenAccessClient, "u-1", "new-token");

    expect(prisma.account.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", providerId: "credential" } });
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
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual({
      passwords: 1,
      sessions: 2,
      passkeys: 1,
      twoFactor: 1,
      apiKeys: 3,
      mcpGrants: 1,
      oauthTokens: 3,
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
