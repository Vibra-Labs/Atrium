import { describe, expect, it } from "bun:test";
import { ssoErrorMessage } from "./sso-sign-in";

describe("ssoErrorMessage", () => {
  it("has nothing to say without a code", () => {
    expect(ssoErrorMessage(null)).toBeNull();
  });

  it("explains each refusal Atrium makes", () => {
    expect(ssoErrorMessage("SSO_NOT_STAFF")).toContain("only for the workspace's owners and admins");
    expect(ssoErrorMessage("SSO_NOT_IN_GROUP")).toContain("no longer in the group");
    expect(ssoErrorMessage("SSO_EMAIL_DOMAIN")).toContain("doesn't match");
    expect(ssoErrorMessage("SSO_NOT_ON_PLAN")).toContain("plan");
    expect(ssoErrorMessage("SSO_SEAT_LIMIT")).toContain("no free seats");
    expect(ssoErrorMessage("SSO_DOMAIN_NOT_VERIFIED")).toContain("isn't finished");
    expect(ssoErrorMessage("SSO_EMAIL_UNVERIFIED")).toContain("hasn't verified");
    expect(ssoErrorMessage("SSO_ACCOUNT_MISMATCH")).toContain("different person");
    expect(ssoErrorMessage("SSO_EMAIL_UNCONFIRMED")).toContain("Confirm your email");
  });

  it("falls back to a generic message for the provider's own errors", () => {
    expect(ssoErrorMessage("invalid_provider")).toBe("Single sign-on didn't work. Please try again, or contact your IT team.");
  });
});
