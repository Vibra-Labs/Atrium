import { describe, it, expect } from "bun:test";
import {
  parsePushEndpoint,
  assertPushEndpointAllowed,
  InvalidPushEndpointError,
  MAX_PUSH_ENDPOINT_LENGTH,
} from "./push-endpoint-guard";
import { SsrfError, type Resolver } from "../embeds/safe-fetch";

const publicResolver: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];

describe("parsePushEndpoint", () => {
  it("accepts a normal https endpoint", () => {
    const url = parsePushEndpoint("https://fcm.googleapis.com/fcm/send/abc123");
    expect(url.host).toBe("fcm.googleapis.com");
  });

  it("rejects http", () => {
    expect(() => parsePushEndpoint("http://fcm.googleapis.com/x")).toThrow(InvalidPushEndpointError);
  });

  it("rejects non-http(s) schemes", () => {
    expect(() => parsePushEndpoint("file:///etc/passwd")).toThrow(InvalidPushEndpointError);
    expect(() => parsePushEndpoint("gopher://x/")).toThrow(InvalidPushEndpointError);
  });

  it("rejects embedded credentials", () => {
    expect(() => parsePushEndpoint("https://user:pass@fcm.googleapis.com/x")).toThrow(
      InvalidPushEndpointError,
    );
  });

  it("rejects an over-long endpoint", () => {
    const long = "https://fcm.googleapis.com/" + "a".repeat(MAX_PUSH_ENDPOINT_LENGTH);
    expect(() => parsePushEndpoint(long)).toThrow(InvalidPushEndpointError);
  });

  it("rejects a non-URL and empty input", () => {
    expect(() => parsePushEndpoint("not a url")).toThrow(InvalidPushEndpointError);
    expect(() => parsePushEndpoint("")).toThrow(InvalidPushEndpointError);
  });
});

describe("assertPushEndpointAllowed", () => {
  it("accepts a public host", async () => {
    const url = await assertPushEndpointAllowed("https://fcm.googleapis.com/fcm/send/x", publicResolver);
    expect(url.host).toBe("fcm.googleapis.com");
  });

  it("rejects loopback literal without any DNS", async () => {
    await expect(assertPushEndpointAllowed("https://127.0.0.1/x")).rejects.toBeInstanceOf(SsrfError);
  });

  it("rejects private literals (RFC1918, link-local, IPv6 loopback)", async () => {
    await expect(assertPushEndpointAllowed("https://10.0.0.5/x")).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPushEndpointAllowed("https://192.168.1.1/x")).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPushEndpointAllowed("https://169.254.169.254/x")).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPushEndpointAllowed("https://[::1]/x")).rejects.toBeInstanceOf(SsrfError);
  });

  it("rejects a host that resolves to a private address", async () => {
    const rebinder: Resolver = async () => [{ address: "127.0.0.1", family: 4 }];
    await expect(assertPushEndpointAllowed("https://evil.example/x", rebinder)).rejects.toBeInstanceOf(
      SsrfError,
    );
  });

  it("still rejects http before any DNS", async () => {
    await expect(assertPushEndpointAllowed("http://fcm.googleapis.com/x", publicResolver)).rejects.toBeInstanceOf(
      InvalidPushEndpointError,
    );
  });
});
