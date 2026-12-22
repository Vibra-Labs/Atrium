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
  | "pushSubscription"
  | "mcpGrant"
  | "mcpPendingGrant"
  | "oauthAccessToken"
  | "oauthRefreshToken"
>;

export interface RevokedAccess {
  passwords: number;
  /** Google (and any other provider) sign-ins linked before the address was proven. */
  socialLinks: number;
  sessions: number;
  passkeys: number;
  twoFactor: number;
  apiKeys: number;
  mcpGrants: number;
  oauthTokens: number;
}

/** What the proof of an email address itself set up, and so stays. */
export interface KeptAccess {
  /** The session the proof signed in with; null when it made none (every session goes). */
  sessionToken: string | null;
  /** True when the proof was setting the password (a password reset), which then stays. */
  password: boolean;
  /** Google's id for the account that did the proving, which then stays linked; null for any other proof. */
  googleId: string | null;
}

/**
 * Removes every way into an account whose email address has just been proven
 * for the first time, keeping only what the proof itself set up (see
 * KeptAccess): passwords, Google sign-ins, other sessions, passkeys, the authenticator app,
 * API keys, connected MCP apps and browser notifications.
 *
 * Whoever holds an invite link (or simply knows the address) can create the
 * account first and set all of these up. When the real person later proves
 * the inbox is theirs, by a magic link, a verify-email link opened away from
 * the browser that signed up, an emailed password reset link, or a Google
 * sign-in Google vouches for, anything set up before that may belong to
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
  keep: KeptAccess,
): Promise<RevokedAccess> {
  const [passwords, socialLinks, sessions, passkeys, twoFactor, , apiKeys, mcpGrants, , accessTokens, refreshTokens] =
    await prisma.$transaction([
      // An empty id list matches no row, so a kept password stays.
      prisma.account.deleteMany({ where: keep.password ? { id: { in: [] } } : { userId, providerId: "credential" } }),
      // A Google account linked before the proof is one Google couldn't vouch for
      // (googleVouchesForEmail), so it may be a previous owner's.
      prisma.account.deleteMany({
        where: {
          userId,
          providerId: { not: "credential" },
          ...(keep.googleId ? { NOT: { providerId: "google", accountId: keep.googleId } } : {}),
        },
      }),
      prisma.session.deleteMany({
        where: keep.sessionToken ? { userId, token: { not: keep.sessionToken } } : { userId },
      }),
      prisma.passkey.deleteMany({ where: { userId } }),
      prisma.twoFactor.deleteMany({ where: { userId } }),
      prisma.user.update({ where: { id: userId }, data: { twoFactorEnabled: false } }),
      prisma.apiKey.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      prisma.mcpGrant.deleteMany({ where: { userId } }),
      prisma.mcpPendingGrant.deleteMany({ where: { userId } }),
      prisma.oauthAccessToken.deleteMany({ where: { userId } }),
      prisma.oauthRefreshToken.deleteMany({ where: { userId } }),
      // Or a browser that subscribed earlier would keep getting the account's notifications.
      prisma.pushSubscription.deleteMany({ where: { userId } }),
    ]);
  return {
    passwords: passwords.count,
    socialLinks: socialLinks.count,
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

/** Query flag a verify-email or Google sign-in redirect carries when the account's earlier sign-in methods were just removed. */
export const CREDENTIALS_RESET_PARAM: string = "credentialsReset";

/**
 * The redirect `location` with `credentialsReset=1` added, so
 * the page it lands on can explain that sign-in methods set up before the
 * confirmation are gone. Only for a redirect back to the web app (`webOrigin`,
 * or a path on the same site) that is not already an error redirect; null
 * otherwise, leaving the redirect as it is.
 *
 * The parameter is appended to `location` as given rather than to a
 * re-serialized URL: Better Auth accepts a callbackURL such as `/.//evil.com`,
 * whose normalized path `//evil.com` would read as another host if written
 * back as a relative Location. Anything whose path normalizes that way, or
 * that holds a backslash or control character (which browsers read as a slash
 * or drop), is left alone.
 */
export function credentialsResetLocation(location: string | null | undefined, webOrigin: string): string | null {
  if (!location) return null;
  if (/[\\\u0000-\u001f\u007f]/.test(location)) return null;
  if (location.startsWith("//")) return null;
  // A path on this site, or an absolute URL on the web app; nothing in between.
  if (!location.startsWith("/") && !location.startsWith(`${webOrigin}/`) && location !== webOrigin) return null;
  let url: URL;
  try {
    url = new URL(location, webOrigin);
  } catch {
    return null;
  }
  if (url.origin !== webOrigin || url.pathname.startsWith("//") || url.searchParams.has("error")) return null;
  const hashAt: number = location.indexOf("#");
  const beforeHash: string = hashAt === -1 ? location : location.slice(0, hashAt);
  const hash: string = hashAt === -1 ? "" : location.slice(hashAt);
  const separator: string = beforeHash.includes("?") ? "&" : "?";
  return `${beforeHash}${separator}${CREDENTIALS_RESET_PARAM}=1${hash}`;
}
