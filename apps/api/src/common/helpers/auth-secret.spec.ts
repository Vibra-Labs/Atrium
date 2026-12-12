import { describe, expect, it } from "bun:test";
import { authSecretError, isPlaceholderSecret } from "./auth-secret";

const SHIPPED_PLACEHOLDERS: string[] = [
  "change-me-in-production",
  "change-me-in-production-min-32-chars",
  "change-me-to-a-random-string-at-least-32-chars",
  "your-secret-here",
  // Public values from .github/workflows/test.yml and the API's own specs.
  "ci-test-secret-that-is-at-least-32-chars",
  "ci-smoke-secret-that-is-at-least-32-chars",
  "a-very-long-secret-for-testing-purposes-at-least-32",
];

describe("isPlaceholderSecret", () => {
  it("flags every placeholder shipped in the repo", () => {
    for (const value of SHIPPED_PLACEHOLDERS) {
      expect(isPlaceholderSecret(value)).toBe(true);
    }
  });

  it("flags anything starting with change-me, ignoring case and whitespace", () => {
    expect(isPlaceholderSecret("change-me-please-this-is-long-enough-to-pass")).toBe(true);
    expect(isPlaceholderSecret("  CHANGE-ME-to-something-random-and-long-enough ")).toBe(true);
  });

  it("accepts a random secret", () => {
    expect(isPlaceholderSecret("q8Zk3vP1+Yx0bN7mR2sT9wL4hJ6fD5cA0eG8iU3oK1M=")).toBe(false);
  });
});

describe("authSecretError", () => {
  it("rejects shipped placeholders even though they are 32+ characters", () => {
    for (const value of SHIPPED_PLACEHOLDERS) {
      const error: string | null = authSecretError(value);
      expect(error).toContain("BETTER_AUTH_SECRET");
      expect(error).toContain("openssl rand -base64 32");
    }
  });

  it("rejects secrets under 32 characters and says how to generate one", () => {
    const error: string | null = authSecretError("x".repeat(31));
    expect(error).toContain("at least 32 characters");
    expect(error).toContain("31");
    expect(error).toContain("openssl rand -base64 32");
  });

  it("accepts a random secret of 32+ characters", () => {
    expect(authSecretError("x".repeat(32))).toBeNull();
    expect(authSecretError("q8Zk3vP1+Yx0bN7mR2sT9wL4hJ6fD5cA0eG8iU3oK1M=")).toBeNull();
  });
});
