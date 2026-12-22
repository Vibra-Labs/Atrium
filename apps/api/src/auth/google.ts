import type { ConfigService } from "@nestjs/config";
import type { GoogleProfile } from "better-auth/social-providers";

export interface GoogleCredentials {
  clientId: string;
  clientSecret: string;
}

/**
 * The operator's own Google OAuth client, or null. Google sign-in is off unless
 * both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set, so a default install
 * never registers the provider or contacts Google.
 */
export function googleCredentials(config: ConfigService): GoogleCredentials | null {
  const clientId: string = (config.get<string>("GOOGLE_CLIENT_ID") ?? "").trim();
  const clientSecret: string = (config.get<string>("GOOGLE_CLIENT_SECRET") ?? "").trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** The claims of Google's ID token that say whether it vouches for the email. */
export interface GoogleEmailClaims {
  email: string;
  email_verified: boolean;
  /** The Google Workspace domain, only on accounts a Workspace admin manages. */
  hd?: string;
}

/**
 * Whether a Google sign-in proves the email address. Google marks the address of
 * any Google account verified once it was confirmed, even years ago, so a
 * personal Google account made on alice@agency.com stays "verified" after she
 * leaves the agency. Only Gmail addresses and Google Workspace accounts are
 * still controlled by whoever controls the mailbox. Anything else counts as
 * unproven: it doesn't link to an existing account, and a new account starts
 * with its email unconfirmed.
 */
export function googleVouchesForEmail(claims: GoogleEmailClaims): boolean {
  if (claims.email_verified !== true) return false;
  if (claims.hd) return true;
  const domain: string = claims.email.split("@").pop()?.toLowerCase() ?? "";
  return domain === "gmail.com" || domain === "googlemail.com";
}

/** Reads the ID token. It came straight from Google's token endpoint over TLS, so its signature isn't checked again. */
export function googleProfile(idToken: string): GoogleProfile {
  return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8")) as GoogleProfile;
}

const SHORT_LIVED_TOKEN_FIELDS: readonly string[] = ["accessToken", "idToken"];

/**
 * An account row with only the refresh token a sign-in provider returned.
 * Atrium never calls Google's APIs; it keeps the refresh token (encrypted, see
 * encryptOAuthTokens) only so GoogleGrantCheckTask can ask Google each day
 * whether the account still stands. The ID token goes because Better Auth's
 * /sign-in/social accepts one, so a leaked one could sign in while it lasts.
 * Fields the write didn't set stay unset.
 */
export function keepOnlyRefreshToken<T extends Record<string, unknown>>(data: T): T {
  const stripped: Record<string, unknown> = { ...data };
  for (const field of SHORT_LIVED_TOKEN_FIELDS) {
    if (field in stripped) stripped[field] = null;
  }
  return stripped as T;
}

/** What Google says about a sign-in it granted. */
export type GoogleGrantStatus = "active" | "revoked" | "unknown";

const GOOGLE_TOKEN_URL: string = "https://oauth2.googleapis.com/token";
const GOOGLE_REVOKE_URL: string = "https://oauth2.googleapis.com/revoke";
const GOOGLE_TIMEOUT_MS: number = 10_000;

/**
 * Asks Google for a fresh access token, only to learn whether the grant still
 * stands. `invalid_grant` means the Google account was deleted or suspended, or
 * its owner removed Atrium's access. Anything else (an outage, a timeout, a
 * misconfigured client) is "unknown", so it never signs anyone out.
 */
export async function checkGoogleGrant(
  credentials: GoogleCredentials,
  refreshToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<GoogleGrantStatus> {
  try {
    const res: Response = await fetchFn(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (res.ok) return "active";
    const body: { error?: unknown } = await res.json().catch(() => ({}));
    return res.status === 400 && body.error === "invalid_grant" ? "revoked" : "unknown";
  } catch (err) {
    console.error("Could not reach Google to check a sign-in grant", err);
    return "unknown";
  }
}

/** Tells Google to forget a grant Atrium no longer needs. Never throws: the link is gone either way. */
export async function revokeGoogleToken(token: string, fetchFn: typeof fetch = fetch): Promise<void> {
  try {
    const res: Response = await fetchFn(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!res.ok) console.error(`Google refused to revoke a token: ${res.status}`);
  } catch (err) {
    console.error("Could not reach Google to revoke a token", err);
  }
}
