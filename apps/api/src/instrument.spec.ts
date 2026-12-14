import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { ErrorEvent } from "@sentry/nestjs";
import { HTTP_INTEGRATION_OPTIONS, scrubEvent, scrubTransaction } from "./instrument";
import type { TransactionEvent } from "./instrument";

describe("scrubEvent", () => {
  it("redacts tokens in the request URL and query string", () => {
    const event = {
      request: {
        url: "https://api.example.com/api/auth/magic-link/verify?token=secret-1&callbackURL=%2F",
        query_string: "token=secret-1&callbackURL=%2F",
        headers: { cookie: "a=1", authorization: "Bearer atr_x", accept: "*/*" },
        cookies: { a: "1" },
      },
    } as unknown as ErrorEvent;

    const scrubbed: ErrorEvent = scrubEvent(event, {});

    expect(scrubbed.request?.url).toBe(
      "https://api.example.com/api/auth/magic-link/verify?token=[redacted]&callbackURL=[redacted]",
    );
    expect(scrubbed.request?.query_string).toBe("token=[redacted]&callbackURL=[redacted]");
    expect(scrubbed.request?.headers).toEqual({ accept: "*/*" });
    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(JSON.stringify(scrubbed)).not.toContain("secret-1");
  });

  it("drops the Referer, which can carry a reset or sign-in token from the page that made the request", () => {
    const event = {
      request: {
        url: "https://api.example.com/api/auth/reset-password",
        headers: {
          referer: "https://app.example.com/reset-password?token=reset-secret",
          Referer: "https://app.example.com/magic-link?token=magic-secret",
          origin: "https://app.example.com",
        },
      },
    } as unknown as ErrorEvent;

    const scrubbed: ErrorEvent = scrubEvent(event, {});

    expect(scrubbed.request?.headers).toEqual({ origin: "https://app.example.com" });
    expect(JSON.stringify(scrubbed)).not.toContain("secret");
  });

  it("drops the Referer from transactions too", () => {
    const event = {
      type: "transaction",
      request: { headers: { referer: "https://app.example.com/reset-password?token=reset-secret" } },
    } as unknown as TransactionEvent;

    expect(JSON.stringify(scrubTransaction(event, {}))).not.toContain("reset-secret");
  });

  it("redacts a token in the path and query strings given as objects or pairs", () => {
    const asObject = scrubEvent(
      {
        request: { url: "https://api.example.com/api/auth/reset-password/tok-9", query_string: { token: "tok-9" } },
      } as unknown as ErrorEvent,
      {},
    );
    expect(asObject.request?.url).toBe("https://api.example.com/api/auth/reset-password/[redacted]");
    expect(asObject.request?.query_string).toEqual({ token: "[redacted]" });

    const asPairs = scrubEvent({ request: { query_string: [["token", "tok-9"]] } } as unknown as ErrorEvent, {});
    expect(asPairs.request?.query_string).toEqual([["token", "[redacted]"]]);
  });
});

describe("scrubTransaction", () => {
  it("redacts tokens in the request, transaction name, trace context and spans", () => {
    const event = {
      type: "transaction",
      transaction: "GET /api/auth/verify-email?token=jwt-secret",
      request: {
        url: "https://api.example.com/api/auth/verify-email?token=jwt-secret",
        query_string: "token=jwt-secret",
        headers: { authorization: "Bearer atr_secret" },
      },
      contexts: {
        trace: {
          span_id: "1",
          trace_id: "2",
          data: { "url.full": "https://api.example.com/api/auth/verify-email?token=jwt-secret", "url.query": "token=jwt-secret" },
        },
      },
      spans: [
        {
          span_id: "3",
          trace_id: "2",
          start_timestamp: 0,
          description: "GET https://api.example.com/api/invitations/inv-secret",
          data: { "http.url": "https://api.example.com/api/invitations/inv-secret", "http.query": "id=inv-secret" },
        },
      ],
    } as unknown as TransactionEvent;

    const scrubbed: TransactionEvent = scrubTransaction(event, {});

    expect(scrubbed.transaction).toBe("GET /api/auth/verify-email?token=[redacted]");
    expect(scrubbed.request?.url).toBe("https://api.example.com/api/auth/verify-email?token=[redacted]");
    expect(scrubbed.request?.headers).toEqual({});
    const serialized: string = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("jwt-secret");
    expect(serialized).not.toContain("inv-secret");
    expect(serialized).not.toContain("atr_secret");
  });

  it("leaves a parameterised transaction name alone", () => {
    const scrubbed = scrubTransaction({ type: "transaction", transaction: "GET /api/projects/:id" } as TransactionEvent, {});
    expect(scrubbed.transaction).toBe("GET /api/projects/:id");
  });
});

describe("request bodies", () => {
  it("tells the http integration not to capture incoming bodies", () => {
    expect(HTTP_INTEGRATION_OPTIONS.maxIncomingRequestBodySize).toBe("none");
  });

  it("drops the request body from errors and transactions", () => {
    const body = { email: "a@b.co", password: "hunter22", code: "123456" };
    const error = scrubEvent({ request: { url: "https://api.example.com/api/auth/sign-in/email", data: body } } as unknown as ErrorEvent, {});
    expect(error.request?.data).toBeUndefined();
    const tx = scrubTransaction({ type: "transaction", request: { data: JSON.stringify(body) } } as unknown as TransactionEvent, {});
    expect(tx.request?.data).toBeUndefined();
    expect(JSON.stringify([error, tx])).not.toContain("hunter22");
  });
});

describe("outgoing URLs", () => {
  const SLACK: string = "https://hooks.slack.com/services/T000/B000/slack-secret";
  const DISCORD: string = "https://discord.com/api/webhooks/123/discord-secret";
  let saved: { WEB_URL?: string; API_URL?: string; BETTER_AUTH_URL?: string };

  beforeEach(() => {
    saved = { WEB_URL: process.env.WEB_URL, API_URL: process.env.API_URL, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL };
    process.env.WEB_URL = "https://app.example.com";
    process.env.API_URL = "https://api.example.com";
    delete process.env.BETTER_AUTH_URL;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it("cuts webhook URLs in outgoing spans to their origin", () => {
    const event = {
      type: "transaction",
      spans: [
        {
          span_id: "1",
          trace_id: "2",
          start_timestamp: 0,
          op: "http.client",
          description: `POST ${SLACK}`,
          data: { url: SLACK, "url.full": DISCORD, "http.target": "/services/T000/B000/slack-secret", "http.query": "x=1" },
        },
        {
          span_id: "3",
          trace_id: "2",
          start_timestamp: 0,
          op: "http.client",
          description: "POST /api/webhooks/123/discord-secret",
          data: {},
        },
      ],
    } as unknown as TransactionEvent;

    const scrubbed: TransactionEvent = scrubTransaction(event, {});

    const [first, second] = scrubbed.spans ?? [];
    expect(first.description).toBe("POST https://hooks.slack.com");
    expect(first.data?.url).toBe("https://hooks.slack.com");
    expect(first.data?.["url.full"]).toBe("https://discord.com");
    expect(first.data?.["http.target"]).toBe("[redacted]");
    expect(first.data?.["http.query"]).toBeUndefined();
    expect(second.description).toBe("POST [redacted]");
    const serialized: string = JSON.stringify(scrubbed);
    expect(serialized).not.toContain("slack-secret");
    expect(serialized).not.toContain("discord-secret");
  });

  it("keeps the app's own URLs, with tokens redacted", () => {
    const event = {
      type: "transaction",
      spans: [
        {
          span_id: "1",
          trace_id: "2",
          start_timestamp: 0,
          op: "http.client",
          description: "GET https://api.example.com/api/auth/reset-password/tok-1?callbackURL=x",
          data: { url: "https://api.example.com/api/auth/reset-password/tok-1" },
        },
      ],
    } as unknown as TransactionEvent;
    const [span] = scrubTransaction(event, {}).spans ?? [];
    expect(span.description).toBe("GET https://api.example.com/api/auth/reset-password/[redacted]?callbackURL=[redacted]");
    expect(span.data?.url).toBe("https://api.example.com/api/auth/reset-password/[redacted]");
  });

  it("cuts outgoing URLs in breadcrumbs (data and message) on errors and transactions", () => {
    const breadcrumbs = (): unknown[] => [
      { category: "http", data: { url: SLACK, method: "POST", "http.query": "a=1", status_code: 200 } },
      { category: "console", message: `send failed for ${DISCORD} (timeout)` },
      { category: "http", data: { url: "https://app.example.com/api/invitations/inv-1" } },
    ];
    const error = scrubEvent({ breadcrumbs: breadcrumbs() } as unknown as ErrorEvent, {});
    const tx = scrubTransaction({ type: "transaction", breadcrumbs: breadcrumbs() } as unknown as TransactionEvent, {});

    for (const event of [error, tx]) {
      const crumbs = event.breadcrumbs ?? [];
      expect(crumbs[0].data).toEqual({ url: "https://hooks.slack.com", method: "POST", status_code: 200 });
      expect(crumbs[1].message).toBe("send failed for https://discord.com (timeout)");
      expect(crumbs[2].data?.url).toBe("https://app.example.com/api/invitations/[redacted]");
      expect(JSON.stringify(event)).not.toContain("secret");
    }
  });
});
