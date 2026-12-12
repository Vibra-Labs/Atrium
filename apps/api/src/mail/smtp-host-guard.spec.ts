import { describe, test, expect } from "bun:test";
import { resolveSmtpConnection, smtpAllowsPrivateHosts } from "./smtp-host-guard";
import type { LookupAll } from "./smtp-host-guard";
import { SsrfError } from "../embeds/safe-fetch";
import type { SmtpConfig } from "./smtp-security";

const smtp = (host: string | null): SmtpConfig => ({ host, port: 587, user: null, pass: null, security: "starttls" });
const resolvesTo = (...addresses: string[]): LookupAll => async (): Promise<string[]> => addresses;
const config = (env: Record<string, string>) => ({ get: (key: string): string | undefined => env[key] });

describe("smtpAllowsPrivateHosts", () => {
  test("self-hosted installs may use a local relay", () => {
    expect(smtpAllowsPrivateHosts(config({}))).toBe(true);
    expect(smtpAllowsPrivateHosts(config({ BILLING_ENABLED: "false" }))).toBe(true);
  });

  test("hosted installs refuse private hosts unless explicitly allowed", () => {
    expect(smtpAllowsPrivateHosts(config({ BILLING_ENABLED: "true" }))).toBe(false);
    expect(smtpAllowsPrivateHosts(config({ BILLING_ENABLED: "true", SMTP_ALLOW_PRIVATE_HOSTS: "true" }))).toBe(true);
  });
});

describe("resolveSmtpConnection", () => {
  test("pins a public host to its checked address and keeps the name for TLS", async () => {
    const options = await resolveSmtpConnection(smtp("smtp.example.com"), false, resolvesTo("203.0.114.10"));
    expect(options.host).toBe("203.0.114.10");
    expect(options.tls).toEqual({ servername: "smtp.example.com" });
  });

  test.each([
    ["loopback", "127.0.0.1"],
    ["RFC1918", "10.1.2.3"],
    ["RFC1918 172.16/12", "172.20.0.5"],
    ["RFC1918 192.168/16", "192.168.1.10"],
    ["cloud metadata", "169.254.169.254"],
    ["CGNAT", "100.64.1.1"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unique-local", "fd00::1"],
    ["IPv6 link-local", "fe80::1"],
    ["unspecified", "0.0.0.0"],
    ["IPv6 unspecified", "::"],
  ])("refuses a host that resolves to a %s address", async (_label: string, address: string) => {
    await expect(resolveSmtpConnection(smtp("mail.attacker.example"), false, resolvesTo(address))).rejects.toBeInstanceOf(SsrfError);
  });

  test("refuses when any resolved address is private", async () => {
    await expect(
      resolveSmtpConnection(smtp("mixed.example"), false, resolvesTo("203.0.114.10", "10.0.0.1")),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  test("refuses a private IP literal without a DNS lookup", async () => {
    const lookup: LookupAll = async (): Promise<string[]> => { throw new Error("should not resolve"); };
    await expect(resolveSmtpConnection(smtp("169.254.169.254"), false, lookup)).rejects.toBeInstanceOf(SsrfError);
  });

  test("connects to a public IP literal directly, with no TLS name override", async () => {
    const options = await resolveSmtpConnection(smtp("203.0.114.10"), false, resolvesTo());
    expect(options.host).toBe("203.0.114.10");
    expect(options.tls).toBeUndefined();
  });

  test("refuses an empty host, which nodemailer would read as localhost", async () => {
    await expect(resolveSmtpConnection(smtp(null), false, resolvesTo("203.0.114.10"))).rejects.toBeInstanceOf(SsrfError);
  });

  test("leaves the host alone when private hosts are allowed", async () => {
    const lookup: LookupAll = async (): Promise<string[]> => { throw new Error("should not resolve"); };
    const options = await resolveSmtpConnection(smtp("localhost"), true, lookup);
    expect(options.host).toBe("localhost");
    expect(options.tls).toBeUndefined();
  });
});
