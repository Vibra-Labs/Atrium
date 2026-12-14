import { describe, test, expect } from "bun:test";
import { redactUrl } from "./redact-url";

describe("redactUrl", () => {
  test("keeps a plain path untouched", () => {
    expect(redactUrl("/api/projects/abc123")).toBe("/api/projects/abc123");
    expect(redactUrl("/api/health")).toBe("/api/health");
  });

  test("redacts every query value but keeps the parameter names", () => {
    expect(redactUrl("/api/auth/magic-link/verify?token=abc.def&callbackURL=%2Fportal")).toBe(
      "/api/auth/magic-link/verify?token=[redacted]&callbackURL=[redacted]",
    );
    expect(redactUrl("/api/auth/verify-email?token=eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6ImEifQ.sig")).toBe(
      "/api/auth/verify-email?token=[redacted]",
    );
    expect(redactUrl("/api/auth/callback/google?code=4%2F0Ab&state=xyz")).toBe(
      "/api/auth/callback/google?code=[redacted]&state=[redacted]",
    );
  });

  test("keeps value-less query flags and an empty query", () => {
    expect(redactUrl("/api/files?download")).toBe("/api/files?download");
    expect(redactUrl("/api/files?")).toBe("/api/files?");
  });

  test("redacts signing-link tokens in the path", () => {
    expect(redactUrl("/api/documents/sign-via-token/s3cr3tT0ken")).toBe(
      "/api/documents/sign-via-token/[redacted]",
    );
    expect(redactUrl("/api/documents/sign-via-token/s3cr3tT0ken/view?inline=1")).toBe(
      "/api/documents/sign-via-token/[redacted]/view?inline=[redacted]",
    );
  });

  test("redacts reset-password tokens in the path", () => {
    expect(redactUrl("/api/auth/reset-password/AbCdEf123456?callbackURL=https%3A%2F%2Fx")).toBe(
      "/api/auth/reset-password/[redacted]?callbackURL=[redacted]",
    );
    // The POST endpoint has no token segment.
    expect(redactUrl("/api/auth/reset-password")).toBe("/api/auth/reset-password");
  });

  test("redacts magic-link and verify-email path tokens but keeps the verify route", () => {
    expect(redactUrl("/api/auth/magic-link/verify")).toBe("/api/auth/magic-link/verify");
    expect(redactUrl("/api/auth/magic-link/tok123")).toBe("/api/auth/magic-link/[redacted]");
    expect(redactUrl("/api/auth/verify-email/tok123")).toBe("/api/auth/verify-email/[redacted]");
  });

  test("redacts invitation ids", () => {
    expect(redactUrl("/api/invitations/inv_9f8e7d6c")).toBe("/api/invitations/[redacted]");
    expect(redactUrl("/api/invitations/inv_9f8e7d6c/sign-in")).toBe("/api/invitations/[redacted]/sign-in");
  });

  test("drops a fragment", () => {
    expect(redactUrl("/api/x?token=a#frag")).toBe("/api/x?token=[redacted]");
  });

  test("handles undefined and empty input", () => {
    expect(redactUrl(undefined)).toBe("");
    expect(redactUrl("")).toBe("");
  });
});
