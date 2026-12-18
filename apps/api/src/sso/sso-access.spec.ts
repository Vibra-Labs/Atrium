import { describe, expect, it } from "bun:test";
import { decideSsoAccess, emailOnDomain, inGroup } from "./sso-access";
import type { SsoAccessInput } from "./sso-access";

function input(overrides: Partial<SsoAccessInput> = {}): SsoAccessInput {
  return {
    email: "ana@example.com",
    provider: { domain: "example.com", domainVerified: true },
    planAllowsSso: true,
    claims: {},
    groupRule: null,
    user: { id: "u1", emailVerified: true },
    membership: { id: "m1", role: "admin", ssoProvisioned: false },
    subject: "idp-sub-1",
    linkedSubject: null,
    ...overrides,
  };
}

describe("emailOnDomain", () => {
  it("matches the domain whatever the case", () => {
    expect(emailOnDomain("Ana@Example.COM", "example.com")).toBe(true);
  });

  it("does not match a subdomain or a lookalike", () => {
    expect(emailOnDomain("ana@eu.example.com", "example.com")).toBe(false);
    expect(emailOnDomain("ana@badexample.com", "example.com")).toBe(false);
    expect(emailOnDomain("ana@example.com.evil.io", "example.com")).toBe(false);
  });

  it("refuses an address without a domain", () => {
    expect(emailOnDomain("ana", "example.com")).toBe(false);
  });
});

describe("inGroup", () => {
  it("finds the group in a list claim, ignoring case and spaces", () => {
    expect(inGroup({ groups: ["Staff", " Atrium Admins "] }, { claim: "groups", group: "atrium admins" })).toBe(true);
  });

  it("accepts a single string claim", () => {
    expect(inGroup({ roles: "atrium" }, { claim: "roles", group: "atrium" })).toBe(true);
  });

  it("is false when the claim is missing or holds something else", () => {
    expect(inGroup({}, { claim: "groups", group: "atrium" })).toBe(false);
    expect(inGroup({ groups: [1, 2] }, { claim: "groups", group: "1" })).toBe(false);
    expect(inGroup({ groups: ["atrium-old"] }, { claim: "groups", group: "atrium" })).toBe(false);
  });
});

describe("decideSsoAccess", () => {
  it("signs in an existing admin", () => {
    expect(decideSsoAccess(input())).toEqual({ kind: "link", userId: "u1" });
  });

  it("signs in an existing owner", () => {
    expect(decideSsoAccess(input({ membership: { id: "m1", role: "owner", ssoProvisioned: false } }))).toEqual({
      kind: "link",
      userId: "u1",
    });
  });

  it("refuses when the domain is not verified", () => {
    expect(decideSsoAccess(input({ provider: { domain: "example.com", domainVerified: false } }))).toEqual({
      kind: "reject",
      code: "SSO_DOMAIN_NOT_VERIFIED",
    });
  });

  it("refuses when the workspace's plan lacks SSO", () => {
    expect(decideSsoAccess(input({ planAllowsSso: false }))).toEqual({ kind: "reject", code: "SSO_NOT_ON_PLAN" });
  });

  it("refuses an address outside the verified domain, even for an admin", () => {
    expect(decideSsoAccess(input({ email: "ana@other.com" }))).toEqual({ kind: "reject", code: "SSO_EMAIL_DOMAIN" });
  });

  it("refuses a portal client, even one in the admin group", () => {
    expect(
      decideSsoAccess(
        input({
          membership: { id: "m1", role: "member", ssoProvisioned: false },
          claims: { groups: ["atrium"] },
          groupRule: { claim: "groups", group: "atrium" },
        }),
      ),
    ).toEqual({ kind: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses someone with no membership when there is no group rule", () => {
    expect(decideSsoAccess(input({ membership: null }))).toEqual({ kind: "reject", code: "SSO_NOT_STAFF" });
    expect(decideSsoAccess(input({ membership: null, user: null }))).toEqual({ kind: "reject", code: "SSO_NOT_STAFF" });
  });

  it("refuses someone with no membership who is not in the group", () => {
    expect(
      decideSsoAccess(
        input({ membership: null, claims: { groups: ["sales"] }, groupRule: { claim: "groups", group: "atrium" } }),
      ),
    ).toEqual({ kind: "reject", code: "SSO_NOT_STAFF" });
  });

  it("adds an existing user in the group as an admin", () => {
    expect(
      decideSsoAccess(
        input({ membership: null, claims: { groups: ["atrium"] }, groupRule: { claim: "groups", group: "atrium" } }),
      ),
    ).toEqual({ kind: "add-admin", userId: "u1" });
  });

  it("creates a new user in the group as an admin", () => {
    expect(
      decideSsoAccess(
        input({
          user: null,
          membership: null,
          claims: { groups: ["atrium"] },
          groupRule: { claim: "groups", group: "atrium" },
        }),
      ),
    ).toEqual({ kind: "create-admin" });
  });

  it("refuses and removes a group-added admin who left the group", () => {
    expect(
      decideSsoAccess(
        input({
          membership: { id: "m1", role: "admin", ssoProvisioned: true },
          claims: { groups: [] },
          groupRule: { claim: "groups", group: "atrium" },
        }),
      ),
    ).toEqual({ kind: "reject", code: "SSO_NOT_IN_GROUP", removeMembershipId: "m1" });
  });

  it("keeps an invited admin who is not in the group", () => {
    expect(
      decideSsoAccess(input({ claims: { groups: [] }, groupRule: { claim: "groups", group: "atrium" } })),
    ).toEqual({ kind: "link", userId: "u1" });
  });

  it("keeps a group-added admin once the owner turns the group rule off", () => {
    expect(decideSsoAccess(input({ membership: { id: "m1", role: "admin", ssoProvisioned: true } }))).toEqual({
      kind: "link",
      userId: "u1",
    });
  });

  it("keeps a group-added admin the owner has since made an owner", () => {
    expect(
      decideSsoAccess(
        input({
          membership: { id: "m1", role: "owner", ssoProvisioned: true },
          groupRule: { claim: "groups", group: "atrium" },
        }),
      ),
    ).toEqual({ kind: "link", userId: "u1" });
  });

  it("refuses an address the identity provider says it hasn't verified", () => {
    for (const value of [false, "false"]) {
      expect(decideSsoAccess(input({ claims: { email_verified: value } }))).toEqual({
        kind: "reject",
        code: "SSO_EMAIL_UNVERIFIED",
      });
    }
  });

  it("accepts a verified or absent email_verified claim", () => {
    expect(decideSsoAccess(input({ claims: { email_verified: true } }))).toEqual({ kind: "link", userId: "u1" });
    expect(decideSsoAccess(input({ claims: {} }))).toEqual({ kind: "link", userId: "u1" });
  });

  it("refuses a second identity-provider user claiming an account already linked to another", () => {
    expect(decideSsoAccess(input({ subject: "attacker", linkedSubject: "idp-sub-1" }))).toEqual({
      kind: "reject",
      code: "SSO_ACCOUNT_MISMATCH",
    });
  });

  it("signs in the identity-provider user already linked to the account", () => {
    expect(decideSsoAccess(input({ linkedSubject: "idp-sub-1" }))).toEqual({ kind: "link", userId: "u1" });
  });

  it("won't make an account nobody has proven the email of an admin through the group", () => {
    expect(
      decideSsoAccess(
        input({
          user: { id: "u1", emailVerified: false },
          membership: null,
          claims: { groups: ["atrium"] },
          groupRule: { claim: "groups", group: "atrium" },
        }),
      ),
    ).toEqual({ kind: "reject", code: "SSO_EMAIL_UNCONFIRMED" });
  });
});
