import { describe, test, expect } from "bun:test";
import { domainVerificationRecord, txtRecordsContain } from "./custom-domain-verification";

const key: Buffer = Buffer.alloc(32, 7);

describe("domainVerificationRecord", () => {
  test("names the record under _atrium-verify on the domain", () => {
    const record = domainVerificationRecord(key, "org-1", "portal.example.com");
    expect(record.type).toBe("TXT");
    expect(record.name).toBe("_atrium-verify.portal.example.com");
    expect(record.value).toMatch(/^atrium-verify=[0-9a-f]{32}$/);
  });

  test("is stable for a workspace and domain", () => {
    expect(domainVerificationRecord(key, "org-1", "a.example.com")).toEqual(domainVerificationRecord(key, "org-1", "a.example.com"));
  });

  test("differs between workspaces, so one workspace's record cannot verify another's claim", () => {
    expect(domainVerificationRecord(key, "org-1", "a.example.com").value)
      .not.toBe(domainVerificationRecord(key, "org-2", "a.example.com").value);
  });

  test("differs between domains and between secrets", () => {
    expect(domainVerificationRecord(key, "org-1", "a.example.com").value)
      .not.toBe(domainVerificationRecord(key, "org-1", "b.example.com").value);
    expect(domainVerificationRecord(key, "org-1", "a.example.com").value)
      .not.toBe(domainVerificationRecord(Buffer.alloc(32, 8), "org-1", "a.example.com").value);
  });
});

describe("txtRecordsContain", () => {
  test("matches a record split into several strings", () => {
    expect(txtRecordsContain([["v=spf1 -all"], ["atrium-verify=", "abc"]], "atrium-verify=abc")).toBe(true);
  });

  test("does not match a prefix or a different value", () => {
    expect(txtRecordsContain([["atrium-verify=abcd"]], "atrium-verify=abc")).toBe(false);
    expect(txtRecordsContain([], "atrium-verify=abc")).toBe(false);
  });
});
