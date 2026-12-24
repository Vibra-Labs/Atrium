import { resolveAddresses, SsrfError, type Resolver } from "../embeds/safe-fetch";

/**
 * SSRF guard for Web Push endpoints (VRB-306).
 *
 * A push endpoint is supplied by the client's browser and stored verbatim, then
 * the server POSTs to it later. Left unchecked, any signed-in client can hand us
 * an address that points at the server itself or an internal service, turning
 * Atrium into a blind SSRF vector.
 *
 * Real push endpoints always belong to a browser vendor's public https push
 * service (Google / Mozilla / Apple), even for localhost installs, so refusing
 * non-https and private addresses costs legitimate clients nothing. The same
 * posture the link unfurler and webhook sender already use (see safe-fetch.ts).
 */

export const MAX_PUSH_ENDPOINT_LENGTH = 2048;

/** Thrown for an endpoint that is structurally invalid (not a reach/DNS problem). */
export class InvalidPushEndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidPushEndpointError";
  }
}

/**
 * Structural validation only, no DNS: must be an https URL, no embedded
 * credentials, within the length cap. Throws `InvalidPushEndpointError`.
 */
export function parsePushEndpoint(endpoint: string): URL {
  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new InvalidPushEndpointError("Push endpoint is required");
  }
  if (endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) {
    throw new InvalidPushEndpointError(
      `Push endpoint exceeds ${MAX_PUSH_ENDPOINT_LENGTH} characters`,
    );
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new InvalidPushEndpointError("Push endpoint is not a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new InvalidPushEndpointError("Push endpoint must use https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new InvalidPushEndpointError("Push endpoint must not contain credentials");
  }
  return url;
}

/**
 * Full check: structure plus the host must resolve only to public addresses.
 * Throws `InvalidPushEndpointError` or `SsrfError`. A `resolve` override is
 * accepted for tests. This is the subscribe-time gate; the send path pins
 * separately (see PushService) so DNS rebinding between the two can't help.
 */
export async function assertPushEndpointAllowed(
  endpoint: string,
  resolve?: Resolver,
): Promise<URL> {
  const url: URL = parsePushEndpoint(endpoint);
  // Throws SsrfError if the host, or any address it resolves to, is private.
  await resolveAddresses(url.hostname, resolve);
  return url;
}

export function isPushEndpointError(err: unknown): boolean {
  return err instanceof InvalidPushEndpointError || err instanceof SsrfError;
}
