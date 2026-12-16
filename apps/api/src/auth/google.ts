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
