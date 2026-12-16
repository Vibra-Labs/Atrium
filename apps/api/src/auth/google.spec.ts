import { describe, expect, it } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { googleCredentials, googleVouchesForEmail, withoutProviderTokens } from "./google";

function configWith(values: Record<string, string>): ConfigService {
  return { get: (key: string) => values[key] } as unknown as ConfigService;
}

describe("googleCredentials", () => {
  it("is on only when both the client id and secret are set", () => {
    expect(googleCredentials(configWith({}))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: "id" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_SECRET: "secret" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "secret" }))).toBeNull();
    expect(googleCredentials(configWith({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" }))).toEqual({
      clientId: "id",
      clientSecret: "secret",
    });
  });
});

describe("googleVouchesForEmail", () => {
  it("trusts Gmail addresses Google reports as verified", () => {
    expect(googleVouchesForEmail({ email: "a@gmail.com", email_verified: true })).toBe(true);
    expect(googleVouchesForEmail({ email: "A@GoogleMail.com", email_verified: true })).toBe(true);
  });

  it("trusts Google Workspace accounts, whose domain admin controls them", () => {
    expect(googleVouchesForEmail({ email: "a@agency.com", email_verified: true, hd: "agency.com" })).toBe(true);
  });

  it("doesn't trust a personal Google account on another domain, which may outlive the mailbox", () => {
    expect(googleVouchesForEmail({ email: "a@agency.com", email_verified: true })).toBe(false);
  });

  it("never trusts an address Google hasn't verified", () => {
    expect(googleVouchesForEmail({ email: "a@gmail.com", email_verified: false })).toBe(false);
    expect(googleVouchesForEmail({ email: "a@agency.com", email_verified: false, hd: "agency.com" })).toBe(false);
  });
});

describe("withoutProviderTokens", () => {
  it("drops the tokens a provider hands back, which Atrium never uses", () => {
    const account: Record<string, unknown> = {
      providerId: "google",
      accountId: "g-1",
      accessToken: "at",
      refreshToken: "rt",
      idToken: "it",
    };
    expect(withoutProviderTokens(account)).toEqual({
      providerId: "google",
      accountId: "g-1",
      accessToken: null,
      refreshToken: null,
      idToken: null,
    });
  });

  it("leaves other fields, and fields that weren't set, alone", () => {
    expect(withoutProviderTokens({ password: "hash" })).toEqual({ password: "hash" });
  });
});
