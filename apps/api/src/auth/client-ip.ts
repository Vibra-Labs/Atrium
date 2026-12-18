import type { IncomingHttpHeaders } from "node:http";
import { getIP } from "better-auth/api";

/**
 * Proxies in front of the API, from TRUSTED_PROXIES (comma-separated IPs or CIDRs).
 * Without them, Better Auth records no IP for a request that passed through more
 * than one proxy, since the rest of the chain could be made up by the client.
 */
export function authIpAddressOptions(): { trustedProxies?: string[] } {
  const proxies: string[] = (process.env.TRUSTED_PROXIES ?? "")
    .split(",")
    .map((p: string) => p.trim())
    .filter(Boolean);
  return proxies.length > 0 ? { trustedProxies: proxies } : {};
}

/**
 * The request's IP exactly as Better Auth stores it on a session, so the two
 * can be compared. Null when no trustworthy IP can be read.
 */
export function loginIpOf(headers: IncomingHttpHeaders): string | null {
  const forwarded: string | string[] | undefined = headers["x-forwarded-for"];
  const webHeaders: Headers = new Headers();
  if (typeof forwarded === "string") webHeaders.set("x-forwarded-for", forwarded);
  return getIP(webHeaders, { advanced: { ipAddress: authIpAddressOptions() } });
}
