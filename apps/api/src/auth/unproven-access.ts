import type { PrismaClient } from "@atrium/database";

export type UnprovenAccessClient = Pick<
  PrismaClient,
  | "$transaction"
  | "account"
  | "session"
  | "passkey"
  | "twoFactor"
  | "user"
  | "apiKey"
  | "mcpGrant"
  | "mcpPendingGrant"
  | "oauthAccessToken"
  | "oauthRefreshToken"
>;

export interface RevokedAccess {
  passwords: number;
  sessions: number;
  passkeys: number;
  twoFactor: number;
  apiKeys: number;
  mcpGrants: number;
  oauthTokens: number;
}

/**
 * Removes every way into an account whose email address has just been proven
 * for the first time, keeping only the session that proved it: passwords,
 * other sessions, passkeys, the authenticator app, API keys and connected MCP
 * apps.
 *
 * Whoever holds an invite link (or simply knows the address) can create the
 * account first and set all of these up. When the real person later proves
 * the inbox is theirs, by a magic link or a verify-email link opened away from
 * the browser that signed up, anything set up before that may belong to
 * someone else.
 *
 * Second factors go too: the account never had a proven owner, so a factor on
 * it proves nothing, and leaving an attacker's TOTP would lock the real person
 * out. Enrolling one now requires a confirmed email (see email-proof.ts).
 * OAuth consent rows stay: they grant nothing without an McpGrant (see
 * McpAuthService.revokeGrant).
 */
export async function revokeUnprovenAccess(
  prisma: UnprovenAccessClient,
  userId: string,
  keepSessionToken: string,
): Promise<RevokedAccess> {
  const [passwords, sessions, passkeys, twoFactor, , apiKeys, mcpGrants, , accessTokens, refreshTokens] =
    await prisma.$transaction([
      prisma.account.deleteMany({ where: { userId, providerId: "credential" } }),
      prisma.session.deleteMany({ where: { userId, token: { not: keepSessionToken } } }),
      prisma.passkey.deleteMany({ where: { userId } }),
      prisma.twoFactor.deleteMany({ where: { userId } }),
      prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } }),
      prisma.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      prisma.mcpGrant.deleteMany({ where: { userId } }),
      prisma.mcpPendingGrant.deleteMany({ where: { userId } }),
      prisma.oauthAccessToken.deleteMany({ where: { userId } }),
      prisma.oauthRefreshToken.deleteMany({ where: { userId } }),
    ]);
  return {
    passwords: passwords.count,
    sessions: sessions.count,
    passkeys: passkeys.count,
    twoFactor: twoFactor.count,
    apiKeys: apiKeys.count,
    mcpGrants: mcpGrants.count,
    oauthTokens: accessTokens.count + refreshTokens.count,
  };
}

/** The error code a first-proof link redirects with when its access could not be revoked. */
export const FIRST_PROOF_FAILED: string = "EMAIL_PROOF_FAILED";

/**
 * Where to send the browser when a /magic-link/verify or /verify-email link
 * failed after the fact, chosen the way Better Auth picks its own error
 * redirect for that endpoint (with `?error=`). Null when the request asked
 * for no redirect, so a plain error response is right.
 */
export function firstProofErrorUrl(
  path: string,
  query: { callbackURL?: unknown; errorCallbackURL?: unknown },
  baseURL: string,
): string | null {
  const callbackURL: string | null = typeof query.callbackURL === "string" && query.callbackURL ? query.callbackURL : null;
  const errorCallbackURL: string | null =
    typeof query.errorCallbackURL === "string" && query.errorCallbackURL ? query.errorCallbackURL : null;
  let target: string | null;
  if (path === "/magic-link/verify") {
    // Better Auth always redirects here, to errorCallbackURL or else callbackURL or else "/".
    target = errorCallbackURL ?? callbackURL ?? "/";
  } else {
    target = callbackURL;
  }
  if (!target) return null;
  try {
    const url = new URL(target, baseURL);
    url.searchParams.set("error", FIRST_PROOF_FAILED);
    return url.toString();
  } catch {
    return null;
  }
}
