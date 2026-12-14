import { describe, expect, it } from "bun:test";
import { betterAuth } from "better-auth";
import { authSecretError, authSecretsError, currentAuthSecret, isPlaceholderSecret, parseAuthSecrets } from "./auth-secret";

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

describe("authSecretsError (BETTER_AUTH_SECRETS, for key rotation)", () => {
  const good: string = "q8Zk3vP1+Yx0bN7mR2sT9wL4hJ6fD5cA0eG8iU3oK1M=";

  it("is fine when unset", () => {
    expect(authSecretsError(undefined)).toBeNull();
    expect(authSecretsError("")).toBeNull();
  });

  it("accepts well-formed entries with strong secrets", () => {
    expect(authSecretsError(`2:${good}, 1:${"y".repeat(32)}`)).toBeNull();
  });

  it("checks every entry, since Better Auth still accepts tokens signed with older ones", () => {
    const error: string | null = authSecretsError(`2:${good},1:change-me-in-production`);
    expect(error).toContain("BETTER_AUTH_SECRETS");
    expect(error).toContain("version 1");
    expect(error).toContain("placeholder");
    expect(authSecretsError(`2:${good},1:short`)).toContain("at least 32 characters");
  });

  it("rejects entries Better Auth could not parse", () => {
    expect(authSecretsError(good)).toContain("<version>:<secret>");
    expect(authSecretsError(`x:${good}`)).toContain("<version>:<secret>");
    expect(authSecretsError(`-1:${good}`)).toContain("non-negative integer");
    expect(authSecretsError("1:")).toContain("empty secret");
    expect(authSecretsError(`1:${good},1:${"y".repeat(32)}`)).toContain("more than once");
  });

  it("reads versions with parseInt, as Better Auth does", () => {
    // "2abc" is version 2 to Better Auth, so it is not malformed; "02" and "2" are the same version.
    expect(authSecretsError(`2abc:${good}`)).toBeNull();
    expect(authSecretsError(`02:${good},2:${"y".repeat(32)}`)).toContain("more than once");
  });
});

describe("parseAuthSecrets / currentAuthSecret", () => {
  const a: string = "a".repeat(40);
  const b: string = "b".repeat(40);

  it("parses entries with trimmed secrets", () => {
    expect(parseAuthSecrets(` 2: ${a} , 1:${b}`)).toEqual([
      { version: 2, value: a },
      { version: 1, value: b },
    ]);
    expect(parseAuthSecrets(undefined)).toBeNull();
  });

  it("is the first BETTER_AUTH_SECRETS entry when set, else BETTER_AUTH_SECRET", () => {
    expect(currentAuthSecret({ BETTER_AUTH_SECRETS: `2:${a},1:${b}`, BETTER_AUTH_SECRET: b })).toBe(a);
    expect(currentAuthSecret({ BETTER_AUTH_SECRET: b })).toBe(b);
    expect(() => currentAuthSecret({})).toThrow();
  });
});

describe("currentAuthSecret matches Better Auth", () => {
  it("names the same secret as the auth instance's context", async () => {
    const saved: string | undefined = process.env.BETTER_AUTH_SECRETS;
    const env = { BETTER_AUTH_SECRETS: `3:${"k8Zq3vP1+Yx0bN7mR2sT9wL4hJ6fD5cA"}, 2:${"z".repeat(40)}`, BETTER_AUTH_SECRET: "q".repeat(40) };
    process.env.BETTER_AUTH_SECRETS = env.BETTER_AUTH_SECRETS;
    try {
      const auth = betterAuth({ secret: env.BETTER_AUTH_SECRET, baseURL: "http://localhost:3001", logger: { disabled: true } });
      expect((await auth.$context).secret).toBe(currentAuthSecret(env));
    } finally {
      if (saved === undefined) delete process.env.BETTER_AUTH_SECRETS;
      else process.env.BETTER_AUTH_SECRETS = saved;
    }
  });
});
