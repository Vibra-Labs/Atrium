import { afterEach, describe, expect, it } from "bun:test";
import { authIpAddressOptions, loginIpOf } from "./client-ip";

describe("client-ip", () => {
  const saved: string | undefined = process.env.TRUSTED_PROXIES;
  afterEach(() => {
    if (saved === undefined) delete process.env.TRUSTED_PROXIES;
    else process.env.TRUSTED_PROXIES = saved;
  });

  it("reads one forwarded IP the way Better Auth records a login", () => {
    expect(loginIpOf({ "x-forwarded-for": "203.0.113.7" })).toBe("203.0.113.7");
  });

  it("masks IPv6 to the /64 that sessions store", () => {
    expect(loginIpOf({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" })).toBe("2001:0db8:0001:0002:0000:0000:0000:0000");
  });

  it("never takes a client-supplied entry from an untrusted chain", () => {
    delete process.env.TRUSTED_PROXIES;
    // Outside dev and test this is null; here Better Auth falls back to localhost, as sessions do.
    expect(loginIpOf({ "x-forwarded-for": "198.51.100.1, 10.0.0.5" })).toBe("127.0.0.1");
  });

  it("skips trusted proxies from the right of the chain", () => {
    process.env.TRUSTED_PROXIES = "10.0.0.0/8, 192.168.0.1";
    expect(loginIpOf({ "x-forwarded-for": "1.2.3.4, 198.51.100.1, 10.0.0.5" })).toBe("198.51.100.1");
  });

  it("takes commas, spaces or both between proxies", () => {
    for (const value of ["10.0.0.0/8,192.168.0.1", "10.0.0.0/8 192.168.0.1", " 10.0.0.0/8 ,  192.168.0.1, "]) {
      process.env.TRUSTED_PROXIES = value;
      expect(authIpAddressOptions()).toEqual({ trustedProxies: ["10.0.0.0/8", "192.168.0.1"] });
    }
  });

  it("understands private_ranges", () => {
    process.env.TRUSTED_PROXIES = "203.0.113.0/24, private_ranges";
    const chain: string = "1.2.3.4, 198.51.100.1, 203.0.113.9, 172.18.0.3, 127.0.0.1, ::1";
    expect(loginIpOf({ "x-forwarded-for": chain })).toBe("198.51.100.1");
  });

  it("passes trusted proxies to Better Auth", () => {
    process.env.TRUSTED_PROXIES = "10.0.0.0/8, 192.168.0.1";
    expect(authIpAddressOptions()).toEqual({ trustedProxies: ["10.0.0.0/8", "192.168.0.1"] });
    delete process.env.TRUSTED_PROXIES;
    expect(authIpAddressOptions()).toEqual({});
  });
});
