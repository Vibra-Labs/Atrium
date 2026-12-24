import type { IncomingHttpHeaders } from "node:http";
import { getIP } from "better-auth/api";

/** What Caddy's `private_ranges` stands for. Better Auth doesn't know the keyword. */
const PRIVATE_RANGES: string[] = [
  "192.168.0.0/16",
  "172.16.0.0/12",
  "10.0.0.0/8",
  "127.0.0.1/8",
  "fd00::/8",
  "::1",
];

/**
 * Proxies in front of the API, from TRUSTED_PROXIES (IPs, CIDRs or `private_ranges`,
 * separated by commas or spaces, as in the Docker image).
 * Without them, Better Auth records no IP for a request that passed through more
 * than one proxy, since the rest of the chain could be made up by the client.
 */
export function authIpAddressOptions(): { trustedProxies?: string[] } {
  const proxies: string[] = (process.env.TRUSTED_PROXIES ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((p: string) => (p === "private_ranges" ? PRIVATE_RANGES : [p]));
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
