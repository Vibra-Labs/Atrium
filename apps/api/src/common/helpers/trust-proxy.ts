/**
 * Express's `trust proxy` setting, from TRUST_PROXY.
 *
 * - unset or empty: `1`, trust only the proxy that connects to the API
 *   (Caddy in the Docker image, or your own reverse proxy)
 * - a whole number: how many proxies to trust, counting from the API
 * - `true` / `false`: trust every proxy (the old default; a client can then
 *   choose its own IP) or none
 * - anything else: a comma-separated list of addresses, subnets or Express's
 *   named ranges (`loopback`, `linklocal`, `uniquelocal`)
 */
export function parseTrustProxy(value: string | undefined): boolean | number | string[] {
  const raw: string = (value ?? "").trim();
  if (!raw) return 1;
  const lower: string = raw.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(raw)) {
    const hops: number = Number(raw);
    if (!Number.isInteger(hops) || hops < 0) {
      throw new Error(`TRUST_PROXY must be a whole number of hops, true, false, or a list of addresses; got "${raw}"`);
    }
    return hops;
  }
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}
