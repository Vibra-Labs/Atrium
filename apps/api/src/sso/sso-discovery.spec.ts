import { describe, expect, it } from "bun:test";
import { DiscoveryError } from "@better-auth/sso";
import { discoverProvider } from "./sso-discovery";
import type { FetchJson } from "./sso-discovery";

const ISSUER = "https://idp.example.com";
const DOC = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
  userinfo_endpoint: `${ISSUER}/userinfo`,
  token_endpoint_auth_methods_supported: ["client_secret_post"],
};

function serving(status: number, body: string): { fetch: FetchJson; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: async (url: string) => {
      urls.push(url);
      return { status, body };
    },
  };
}

describe("discoverProvider", () => {
  it("reads the discovery document through the given fetcher and hydrates the config", async () => {
    const s = serving(200, JSON.stringify(DOC));
    const config = await discoverProvider(ISSUER, s.fetch);
    expect(s.urls).toEqual([`${ISSUER}/.well-known/openid-configuration`]);
    expect(config).toMatchObject({
      issuer: ISSUER,
      discoveryEndpoint: `${ISSUER}/.well-known/openid-configuration`,
      authorizationEndpoint: `${ISSUER}/authorize`,
      tokenEndpoint: `${ISSUER}/token`,
      jwksEndpoint: `${ISSUER}/jwks`,
      userInfoEndpoint: `${ISSUER}/userinfo`,
      tokenEndpointAuthentication: "client_secret_post",
    });
  });

  it("reports a missing document without echoing the response", async () => {
    const err: unknown = await discoverProvider(ISSUER, serving(404, "internal secret page").fetch).catch((e) => e);
    expect(err).toBeInstanceOf(DiscoveryError);
    expect((err as DiscoveryError).code).toBe("discovery_not_found");
    expect((err as Error).message).not.toContain("secret");
  });

  it("reports a body that isn't JSON", async () => {
    const err: unknown = await discoverProvider(ISSUER, serving(200, "<html>").fetch).catch((e) => e);
    expect((err as DiscoveryError).code).toBe("discovery_invalid_json");
  });

  it("refuses a document for another issuer", async () => {
    const s = serving(200, JSON.stringify({ ...DOC, issuer: "https://other.example.com" }));
    await expect(discoverProvider(ISSUER, s.fetch)).rejects.toBeInstanceOf(DiscoveryError);
  });

  it("turns a failed fetch into a discovery error", async () => {
    const failing: FetchJson = async () => {
      throw new Error("resolves to 10.0.0.5");
    };
    const err: unknown = await discoverProvider(ISSUER, failing).catch((e) => e);
    expect((err as DiscoveryError).code).toBe("discovery_unexpected_error");
  });
});
