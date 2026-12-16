import { describe, expect, it } from "bun:test";
import express from "express";
import type { AddressInfo } from "node:net";
import { parseTrustProxy } from "./trust-proxy";

describe("parseTrustProxy", () => {
  it("trusts one hop by default", () => {
    expect(parseTrustProxy(undefined)).toBe(1);
    expect(parseTrustProxy("")).toBe(1);
    expect(parseTrustProxy("  ")).toBe(1);
  });

  it("reads a hop count", () => {
    expect(parseTrustProxy("2")).toBe(2);
    expect(parseTrustProxy("0")).toBe(0);
  });

  it("reads true and false", () => {
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("FALSE")).toBe(false);
  });

  it("reads a list of addresses, subnets and Express's named ranges", () => {
    expect(parseTrustProxy("loopback, 10.0.0.0/8 ,173.245.48.0/20")).toEqual([
      "loopback",
      "10.0.0.0/8",
      "173.245.48.0/20",
    ]);
  });

  it("rejects a negative or fractional count", () => {
    expect(() => parseTrustProxy("-1")).toThrow();
    expect(() => parseTrustProxy("1.5")).toThrow();
  });
});

describe("trust proxy with the default", () => {
  /** The client IP Express settles on for a request carrying this X-Forwarded-For. */
  async function ipSeen(value: string | undefined, forwardedFor: string): Promise<string> {
    const app = express();
    app.set("trust proxy", parseTrustProxy(value));
    app.get("/ip", (req, res) => {
      res.send(req.ip);
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const res: Response = await fetch(`http://127.0.0.1:${port}/ip`, { headers: { "X-Forwarded-For": forwardedFor } });
      return await res.text();
    } finally {
      server.close();
    }
  }

  it("ignores a spoofed X-Forwarded-For entry beyond the trusted hop", async () => {
    // The client sent "6.6.6.6"; the one trusted proxy appended the real address.
    expect(await ipSeen(undefined, "6.6.6.6, 203.0.113.7")).toBe("203.0.113.7");
  });

  it("follows two hops when told to", async () => {
    expect(await ipSeen("2", "6.6.6.6, 198.51.100.4, 203.0.113.7")).toBe("198.51.100.4");
  });
});
