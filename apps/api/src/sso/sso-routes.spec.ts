import { describe, expect, it } from "bun:test";
import { isBlockedSsoRoute } from "./sso-routes";

const url = (path: string): URL => new URL(`http://internal${path}`);

describe("isBlockedSsoRoute", () => {
  it("leaves starting and finishing an SSO sign-in open", () => {
    expect(isBlockedSsoRoute(url("/api/auth/sign-in/sso"))).toBe(false);
    expect(isBlockedSsoRoute(url("/api/auth/sso/callback/ws-1?code=x&state=y"))).toBe(false);
  });

  it("blocks the plugin's provider management, which Atrium's own endpoints replace", () => {
    for (const path of [
      "/api/auth/sso/register",
      "/api/auth/sso/update-provider",
      "/api/auth/sso/delete-provider",
      "/api/auth/sso/get-provider",
      "/api/auth/sso/providers",
      "/api/auth/sso/request-domain-verification",
      "/api/auth/sso/verify-domain",
    ]) {
      expect(isBlockedSsoRoute(url(path))).toBe(true);
    }
  });

  it("blocks SAML and the shared callback, which Atrium does not use", () => {
    expect(isBlockedSsoRoute(url("/api/auth/sso/saml2/sp/metadata"))).toBe(true);
    expect(isBlockedSsoRoute(url("/api/auth/sso/saml2/sp/acs/ws-1"))).toBe(true);
    expect(isBlockedSsoRoute(url("/api/auth/sso/callback"))).toBe(true);
  });

  it("is not fooled by case, doubled slashes or encoding", () => {
    expect(isBlockedSsoRoute(url("/api/auth/SSO/Register"))).toBe(true);
    expect(isBlockedSsoRoute(url("/api/auth//sso/register/"))).toBe(true);
    expect(isBlockedSsoRoute(url("/api/auth/%73so/register"))).toBe(true);
  });

  it("ignores other routes", () => {
    expect(isBlockedSsoRoute(url("/api/auth/get-session"))).toBe(false);
  });
});
