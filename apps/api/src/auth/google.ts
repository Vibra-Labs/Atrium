import type { ConfigService } from "@nestjs/config";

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

const PROVIDER_TOKEN_FIELDS: readonly string[] = ["accessToken", "refreshToken", "idToken"];

/**
 * An account row without the tokens a sign-in provider returned. Atrium uses
 * Google only to sign people in and never calls Google's APIs, so keeping the
 * tokens would only give a database leak something more to expose. Fields the
 * write didn't set stay unset.
 */
export function withoutProviderTokens<T extends Record<string, unknown>>(data: T): T {
  const stripped: Record<string, unknown> = { ...data };
  for (const field of PROVIDER_TOKEN_FIELDS) {
    if (field in stripped) stripped[field] = null;
  }
  return stripped as T;
}
