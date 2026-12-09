import { describe, expect, it, mock } from "bun:test";
import { createHash } from "node:crypto";
import type { ConfigService } from "@nestjs/config";
import { RedditConversionsService, isRedditSignup, type FetchFn } from "./reddit-conversions";

const makeConfig = (vals: Record<string, string> = {}) =>
  ({ get: (key: string, def?: string) => vals[key] ?? def }) as unknown as ConfigService;

const makeLogger = () =>
  ({ error: mock(() => {}), warn: mock(() => {}), info: mock(() => {}) }) as unknown as never;

const CONFIGURED: Record<string, string> = {
  REDDIT_ADS_ACCOUNT_ID: "a2_test123",
  REDDIT_CONVERSIONS_TOKEN: "secret-token",
};

function okFetch(): ReturnType<typeof mock> {
  return mock((_url: string, _init: RequestInit) => Promise.resolve(new Response("{}", { status: 200 })));
}

const signup = {
  conversionId: "org-1",
  email: "  Pat@Example.com ",
  userAgent: "Mozilla/5.0",
  attribution: { utm_source: "reddit", rdt_cid: "click-abc" },
};

describe("isRedditSignup", () => {
  it("is true for a Reddit click id", () => {
    expect(isRedditSignup({ rdt_cid: "x" })).toBe(true);
  });

  it("is false for organic Reddit traffic with no ad click id", () => {
    expect(isRedditSignup({ utm_source: "reddit" })).toBe(false);
    expect(isRedditSignup({ src: "reddit" })).toBe(false);
  });

  it("is false otherwise", () => {
    expect(isRedditSignup({ utm_source: "google" })).toBe(false);
    expect(isRedditSignup(undefined)).toBe(false);
  });
});

describe("RedditConversionsService.sendSignup", () => {
  it("posts a SignUp conversion with the click id and a hashed email", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);

    await service.sendSignup(signup);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://ads-api.reddit.com/api/v2.0/conversions/events/a2_test123");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");

    const sent = JSON.parse(init.body as string) as {
      test_mode: boolean;
      events: Array<Record<string, unknown>>;
    };
    expect(sent.test_mode).toBe(false);
    const event = sent.events[0];
    expect(event.event_type).toEqual({ tracking_type: "SignUp" });
    expect(event.click_id).toBe("click-abc");
    expect(event.event_metadata).toEqual({ conversion_id: "org-1" });
    expect(event.user).toEqual({
      email: createHash("sha256").update("pat@example.com").digest("hex"),
      user_agent: "Mozilla/5.0",
    });
    expect(typeof event.event_at).toBe("string");
  });

  it("sets test mode when asked", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(
      makeConfig({ ...CONFIGURED, REDDIT_CONVERSIONS_TEST_MODE: "true" }),
      makeLogger(),
      fetchFn as unknown as FetchFn,
    );
    await service.sendSignup(signup);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect((JSON.parse(init.body as string) as { test_mode: boolean }).test_mode).toBe(true);
  });

  it("does nothing for an organic Reddit signup with no ad click id", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendSignup({ ...signup, attribution: { utm_source: "reddit", src: "reddit" } });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("gives up on a slow request instead of holding it open", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendSignup(signup);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("does nothing when not configured", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendSignup(signup);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing for a signup that did not come from Reddit", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendSignup({ ...signup, attribution: { utm_source: "google" } });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing on the demo instance", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(
      makeConfig({ ...CONFIGURED, DEMO_MODE: "true" }),
      makeLogger(),
      fetchFn as unknown as FetchFn,
    );
    await service.sendSignup(signup);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("logs and does not throw when Reddit rejects the event", async () => {
    const fetchFn = mock(() => Promise.resolve(new Response("bad", { status: 400 })));
    const logger = makeLogger() as unknown as { error: ReturnType<typeof mock> };
    const service = new RedditConversionsService(makeConfig(CONFIGURED), logger as never, fetchFn as unknown as FetchFn);
    await service.sendSignup(signup);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it("logs and does not throw when the request fails", async () => {
    const fetchFn = mock(() => Promise.reject(new Error("network down")));
    const logger = makeLogger() as unknown as { error: ReturnType<typeof mock> };
    const service = new RedditConversionsService(makeConfig(CONFIGURED), logger as never, fetchFn as unknown as FetchFn);
    await service.sendSignup(signup);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
