import { describe, expect, it } from "bun:test";
import type { ErrorEvent } from "@sentry/nestjs";
import { scrubEvent, scrubTransaction } from "./instrument";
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
