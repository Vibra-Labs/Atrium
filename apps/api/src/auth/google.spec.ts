import { describe, expect, it } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { checkGoogleGrant, googleCredentials, googleVouchesForEmail, keepOnlyRefreshToken, revokeGoogleToken } from "./google";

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

describe("keepOnlyRefreshToken", () => {
  it("drops the access and ID tokens and keeps the refresh token for the daily check", () => {
    const account: Record<string, unknown> = {
      providerId: "google",
      accountId: "g-1",
      accessToken: "at",
      refreshToken: "rt",
      idToken: "it",
    };
    expect(keepOnlyRefreshToken(account)).toEqual({
      providerId: "google",
      accountId: "g-1",
      accessToken: null,
      refreshToken: "rt",
      idToken: null,
    });
  });

  it("leaves other fields, and fields that weren't set, alone", () => {
    expect(keepOnlyRefreshToken({ password: "hash" })).toEqual({ password: "hash" });
  });
});

describe("checkGoogleGrant", () => {
  const credentials = { clientId: "id", clientSecret: "secret" };

  function fetchAnswering(status: number, body: unknown): { fetchFn: typeof fetch; bodies: string[] } {
    const bodies: string[] = [];
    const fetchFn = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      bodies.push(String(init?.body));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
    return { fetchFn, bodies };
  }

  it("is active when Google issues an access token", async () => {
    const { fetchFn, bodies } = fetchAnswering(200, { access_token: "at" });
    expect(await checkGoogleGrant(credentials, "rt", fetchFn)).toBe("active");
    const sent = new URLSearchParams(bodies[0]);
    expect(sent.get("grant_type")).toBe("refresh_token");
    expect(sent.get("refresh_token")).toBe("rt");
    expect(sent.get("client_id")).toBe("id");
    expect(sent.get("client_secret")).toBe("secret");
  });

  it("is revoked when Google answers invalid_grant", async () => {
    const { fetchFn } = fetchAnswering(400, { error: "invalid_grant" });
    expect(await checkGoogleGrant(credentials, "rt", fetchFn)).toBe("revoked");
  });

  it("is unknown for anything else, so nobody is signed out by an outage or a misconfiguration", async () => {
    expect(await checkGoogleGrant(credentials, "rt", fetchAnswering(400, { error: "invalid_client" }).fetchFn)).toBe("unknown");
    expect(await checkGoogleGrant(credentials, "rt", fetchAnswering(503, {}).fetchFn)).toBe("unknown");
    const failing = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await checkGoogleGrant(credentials, "rt", failing)).toBe("unknown");
  });
});

describe("revokeGoogleToken", () => {
  it("asks Google to revoke the token", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchFn = (async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(url), body: String(init?.body) });
      return new Response("", { status: 200 });
    }) as typeof fetch;
    await revokeGoogleToken("rt", fetchFn);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/revoke");
    expect(new URLSearchParams(calls[0].body).get("token")).toBe("rt");
  });

  it("never throws: the link is gone either way", async () => {
    const failing = (async (): Promise<Response> => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    await expect(revokeGoogleToken("rt", failing)).resolves.toBeUndefined();
  });
});
