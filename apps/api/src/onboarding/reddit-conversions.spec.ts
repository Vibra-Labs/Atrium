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
    expect(url).toBe("https://ads-api.reddit.com/api/v3/pixels/a2_test123/conversion_events");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");

    const sent = JSON.parse(init.body as string) as {
      data: { test_id?: string; events: Array<Record<string, unknown>> };
    };
    expect(sent.data.test_id).toBeUndefined();
    const event = sent.data.events[0];
    expect(event.type).toEqual({ tracking_type: "SIGN_UP" });
    expect(event.action_source).toBe("WEBSITE");
    expect(event.click_id).toBe("click-abc");
    expect(event.metadata).toEqual({ conversion_id: "org-1" });
    expect(event.user).toEqual({
      email: createHash("sha256").update("pat@example.com").digest("hex"),
      user_agent: "Mozilla/5.0",
    });
    // v3 wants Unix epoch milliseconds.
    expect(typeof event.event_at).toBe("number");
    expect(Math.abs((event.event_at as number) - Date.now())).toBeLessThan(60_000);
  });

  // Sends the events to Reddit's Event testing panel instead of counting them.
  it("sends the test id when one is set", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(
      makeConfig({ ...CONFIGURED, REDDIT_CONVERSIONS_TEST_ID: "t2_testid" }),
      makeLogger(),
      fetchFn as unknown as FetchFn,
    );
    await service.sendSignup(signup);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect((JSON.parse(init.body as string) as { data: { test_id: string } }).data.test_id).toBe("t2_testid");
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

describe("RedditConversionsService.sendPurchase", () => {
  const purchase = {
    conversionId: "cs_test_1",
    clickId: "click-abc",
    email: " Pat@Example.com",
    value: 49,
    currency: "usd",
  };

  it("posts a Purchase conversion with the value, currency and click id", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);

    await service.sendPurchase(purchase);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    const event = (JSON.parse(init.body as string) as { data: { events: Array<Record<string, unknown>> } }).data
      .events[0];
    expect(event.type).toEqual({ tracking_type: "PURCHASE" });
    expect(event.action_source).toBe("WEBSITE");
    expect(event.click_id).toBe("click-abc");
    expect(event.metadata).toEqual({
      conversion_id: "cs_test_1",
      value: 49,
      currency: "USD",
      item_count: 1,
    });
    expect(event.user).toEqual({ email: createHash("sha256").update("pat@example.com").digest("hex") });
  });

  it("sends no user block when there is no email", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(CONFIGURED), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendPurchase({ ...purchase, email: undefined });
    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    const event = (JSON.parse(init.body as string) as { data: { events: Array<Record<string, unknown>> } }).data
      .events[0];
    expect(event.user).toBeUndefined();
  });

  it("does nothing when not configured", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(makeConfig(), makeLogger(), fetchFn as unknown as FetchFn);
    await service.sendPurchase(purchase);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing on the demo instance", async () => {
    const fetchFn = okFetch();
    const service = new RedditConversionsService(
      makeConfig({ ...CONFIGURED, DEMO_MODE: "true" }),
      makeLogger(),
      fetchFn as unknown as FetchFn,
    );
    await service.sendPurchase(purchase);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("logs and does not throw when Reddit rejects the event", async () => {
    const fetchFn = mock(() => Promise.resolve(new Response("bad", { status: 400 })));
    const logger = makeLogger() as unknown as { error: ReturnType<typeof mock> };
    const service = new RedditConversionsService(makeConfig(CONFIGURED), logger as never, fetchFn as unknown as FetchFn);
    await service.sendPurchase(purchase);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
