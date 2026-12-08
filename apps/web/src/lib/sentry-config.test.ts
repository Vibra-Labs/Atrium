import { describe, expect, it } from "bun:test";
import {
  browserSentryAlwaysOn,
  isSentryAlwaysOn,
  SENTRY_ENABLED_ATTRIBUTE,
  shouldBundleSentry,
  shouldInitServerSentry,
} from "./sentry-config";

describe("shouldBundleSentry", () => {
  it("is false without a public DSN", () => {
    expect(shouldBundleSentry({})).toBe(false);
    expect(shouldBundleSentry({ NEXT_PUBLIC_SENTRY_DSN: "" })).toBe(false);
  });

  it("is true with a public DSN", () => {
    expect(shouldBundleSentry({ NEXT_PUBLIC_SENTRY_DSN: "https://k@sentry.io/1" })).toBe(true);
  });
});

describe("shouldInitServerSentry", () => {
  it("is false without a server DSN, even when the public one is set", () => {
    expect(shouldInitServerSentry({ NEXT_PUBLIC_SENTRY_DSN: "https://k@sentry.io/1" })).toBe(false);
  });

  it("is true with a server DSN", () => {
    expect(shouldInitServerSentry({ SENTRY_DSN: "https://k@sentry.io/1" })).toBe(true);
  });
});

describe("isSentryAlwaysOn", () => {
  it("is true only when the running server has SENTRY_ENABLED=true", () => {
    expect(isSentryAlwaysOn({ SENTRY_ENABLED: "true" })).toBe(true);
    expect(isSentryAlwaysOn({})).toBe(false);
    expect(isSentryAlwaysOn({ SENTRY_ENABLED: "false" })).toBe(false);
  });

  it("ignores the build-time NEXT_PUBLIC_SENTRY_ENABLED baked into the published image", () => {
    expect(isSentryAlwaysOn({ NEXT_PUBLIC_SENTRY_ENABLED: "true" })).toBe(false);
  });
});

describe("browserSentryAlwaysOn", () => {
  function root(attrs: Record<string, string>): Pick<Element, "getAttribute"> {
    return { getAttribute: (name: string): string | null => attrs[name] ?? null };
  }

  it("reads the marker the server put on <html>", () => {
    expect(browserSentryAlwaysOn(root({ [SENTRY_ENABLED_ATTRIBUTE]: "true" }))).toBe(true);
  });

  it("is false without the marker, so a self-hosted browser sends nothing", () => {
    expect(browserSentryAlwaysOn(root({}))).toBe(false);
  });
});
