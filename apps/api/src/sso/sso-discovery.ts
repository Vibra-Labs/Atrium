import {
  DiscoveryError,
  computeDiscoveryUrl,
  normalizeDiscoveryUrls,
  selectTokenEndpointAuthMethod,
  validateDiscoveryDocument,
} from "@better-auth/sso";
import type { HydratedOIDCConfig } from "@better-auth/sso";
import { safeFetch } from "../embeds/safe-fetch";

/** Fetches a URL and returns its status and body. */
export type FetchJson = (url: string) => Promise<{ status: number; body: string }>;

type DiscoveryDocument = Parameters<typeof validateDiscoveryDocument>[0];

/**
 * The connection goes to the address that was checked to be public, so a
 * hostname that resolves differently the second time can't point it inside
 * the network (DNS rebinding). https only, size and time limited.
 */
const pinnedJson: FetchJson = async (url: string) => {
  const result = await safeFetch(url, { accept: "application/json", timeoutMs: 10_000, maxBytes: 512_000 });
  return { status: result.status, body: result.body };
};

const httpsOnly = (url: string): boolean => url.startsWith("https://");

/**
 * The plugin's discoverOIDCConfig, with Atrium's pinned fetch in place of its
 * own: the plugin's validation and normalization, run on what safeFetch read.
 * Failures carry a fixed message, never the response.
 */
export async function discoverProvider(issuer: string, fetchJson: FetchJson = pinnedJson): Promise<HydratedOIDCConfig> {
  const discoveryEndpoint: string = computeDiscoveryUrl(issuer);
  let response: { status: number; body: string };
  try {
    response = await fetchJson(discoveryEndpoint);
  } catch (err) {
    throw new DiscoveryError("discovery_unexpected_error", "The discovery document could not be fetched", undefined, {
      cause: err,
    });
  }
  if (response.status !== 200) {
    throw new DiscoveryError("discovery_not_found", `The discovery document answered with HTTP ${response.status}`);
  }
  let doc: DiscoveryDocument;
  try {
    doc = JSON.parse(response.body) as DiscoveryDocument;
  } catch (err) {
    throw new DiscoveryError("discovery_invalid_json", "The discovery document is not JSON", undefined, { cause: err });
  }
  validateDiscoveryDocument(doc, issuer);
  const normalized: DiscoveryDocument = normalizeDiscoveryUrls(doc, issuer, httpsOnly);
  return {
    issuer: normalized.issuer,
    discoveryEndpoint,
    authorizationEndpoint: normalized.authorization_endpoint,
    tokenEndpoint: normalized.token_endpoint,
    jwksEndpoint: normalized.jwks_uri,
    userInfoEndpoint: normalized.userinfo_endpoint,
    tokenEndpointAuthentication: selectTokenEndpointAuthMethod(normalized),
    scopesSupported: normalized.scopes_supported,
  };
}
