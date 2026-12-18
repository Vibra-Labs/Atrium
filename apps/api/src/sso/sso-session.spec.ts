import { describe, expect, it } from "bun:test";
import { providerIdForWorkspace, signInMethodFor, workspaceIdFromProviderId } from "./sso-session";

describe("signInMethodFor", () => {
  it("marks a session created by the SSO callback", () => {
    expect(signInMethodFor({ path: "/sso/callback/ws-1", currentSignInMethod: null })).toBe("sso");
  });

  it("leaves other sign-ins unmarked", () => {
    expect(signInMethodFor({ path: "/sign-in/email", currentSignInMethod: null })).toBeNull();
    expect(signInMethodFor({ path: "/callback/google", currentSignInMethod: null })).toBeNull();
    expect(signInMethodFor({ path: "/magic-link/verify", currentSignInMethod: "sso" })).toBeNull();
    expect(signInMethodFor({ path: "/passkey/verify-authentication", currentSignInMethod: "sso" })).toBeNull();
  });

  it("carries SSO into the session that replaces it after a step-up or a security change", () => {
    for (const path of [
      "/two-factor/verify-totp",
      "/two-factor/verify-backup-code",
      "/two-factor/enable",
      "/two-factor/disable",
      "/change-password",
    ]) {
      expect(signInMethodFor({ path, currentSignInMethod: "sso" })).toBe("sso");
    }
  });

  it("does not carry another user's SSO", () => {
    expect(signInMethodFor({ path: "/two-factor/verify-totp", currentSignInMethod: "sso", sameUser: false })).toBeNull();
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
