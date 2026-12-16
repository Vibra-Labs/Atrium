import { describe, expect, it, mock } from "bun:test";
import type { ConfigService } from "@nestjs/config";
import { turnstileEnabled, verifyTurnstile } from "./turnstile";

const config = (vals: Record<string, string>): ConfigService =>
  ({ get: (key: string) => vals[key] }) as unknown as ConfigService;

function fetchReturning(body: unknown, ok: boolean = true): typeof fetch {
  return mock(() => Promise.resolve({ ok, json: async () => body } as Response)) as unknown as typeof fetch;
}

describe("turnstileEnabled", () => {
  it("needs both the site key and the secret", () => {
    expect(turnstileEnabled(config({}))).toBe(false);
    expect(turnstileEnabled(config({ TURNSTILE_SITE_KEY: "site" }))).toBe(false);
    expect(turnstileEnabled(config({ TURNSTILE_SECRET_KEY: "secret" }))).toBe(false);
    expect(turnstileEnabled(config({ TURNSTILE_SITE_KEY: "site", TURNSTILE_SECRET_KEY: "secret" }))).toBe(true);
  });
});

describe("verifyTurnstile", () => {
  it("accepts a token Cloudflare reports as valid and sends the secret and token", async () => {
    const fetchFn = fetchReturning({ success: true });
    expect(await verifyTurnstile("secret", "tok", fetchFn)).toBe(true);

    const [url, init] = (fetchFn as unknown as ReturnType<typeof mock>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const sent = new URLSearchParams(String(init.body));
    expect(sent.get("secret")).toBe("secret");
    expect(sent.get("response")).toBe("tok");
    expect(sent.has("remoteip")).toBe(false);
  });

  it("refuses a token Cloudflare rejects", async () => {
    expect(await verifyTurnstile("secret", "tok", fetchReturning({ success: false }))).toBe(false);
  });

  it("refuses a missing token without calling Cloudflare", async () => {
    const fetchFn = fetchReturning({ success: true });
    expect(await verifyTurnstile("secret", undefined, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("fails closed when Cloudflare can't be reached or errors", async () => {
    const failing = mock(() => Promise.reject(new Error("network"))) as unknown as typeof fetch;
    expect(await verifyTurnstile("secret", "tok", failing)).toBe(false);
    expect(await verifyTurnstile("secret", "tok", fetchReturning({ success: true }, false))).toBe(false);
  });
});
