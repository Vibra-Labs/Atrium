import { describe, expect, it } from "bun:test";
import { providerIdForWorkspace, ssoWorkspaceFor, workspaceIdFromProviderId } from "./sso-session";

describe("ssoWorkspaceFor", () => {
  it("records the workspace whose provider the SSO callback came through", () => {
    expect(ssoWorkspaceFor({ path: "/sso/callback/ws-1", providerId: "ws-1", currentSsoWorkspaceId: null })).toBe("1");
  });

  it("records nothing for a callback whose provider is not Atrium's", () => {
    expect(ssoWorkspaceFor({ path: "/sso/callback/okta", providerId: "okta", currentSsoWorkspaceId: null })).toBeNull();
    expect(ssoWorkspaceFor({ path: "/sso/callback/ws-1", providerId: null, currentSsoWorkspaceId: null })).toBeNull();
  });

  it("leaves other sign-ins unmarked", () => {
    expect(ssoWorkspaceFor({ path: "/sign-in/email", providerId: null, currentSsoWorkspaceId: null })).toBeNull();
    expect(ssoWorkspaceFor({ path: "/callback/google", providerId: null, currentSsoWorkspaceId: null })).toBeNull();
    expect(ssoWorkspaceFor({ path: "/magic-link/verify", providerId: null, currentSsoWorkspaceId: "1" })).toBeNull();
    expect(
      ssoWorkspaceFor({ path: "/passkey/verify-authentication", providerId: null, currentSsoWorkspaceId: "1" }),
    ).toBeNull();
  });

  it("carries the SSO workspace into the session that replaces it after a step-up or a security change", () => {
    for (const path of [
      "/two-factor/verify-totp",
      "/two-factor/verify-backup-code",
      "/two-factor/enable",
      "/two-factor/disable",
      "/change-password",
    ]) {
      expect(ssoWorkspaceFor({ path, providerId: null, currentSsoWorkspaceId: "1" })).toBe("1");
    }
  });

  it("does not carry another user's SSO", () => {
    expect(
      ssoWorkspaceFor({ path: "/two-factor/verify-totp", providerId: null, currentSsoWorkspaceId: "1", sameUser: false }),
    ).toBeNull();
  });
});

describe("provider ids", () => {
  it("round-trips a workspace id", () => {
    expect(workspaceIdFromProviderId(providerIdForWorkspace("org_123"))).toBe("org_123");
  });

  it("rejects ids that are not Atrium's", () => {
    expect(workspaceIdFromProviderId("okta")).toBeNull();
    expect(workspaceIdFromProviderId("ws-")).toBeNull();
  });
});
