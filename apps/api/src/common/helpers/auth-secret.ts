/** Secret values that are public: this repo's compose files, .env.example, docs, CI workflows and specs. */
const KNOWN_PLACEHOLDERS: ReadonlySet<string> = new Set([
  "change-me-in-production",
  "change-me-in-production-min-32-chars",
  "change-me-to-a-random-string-at-least-32-chars",
  "your-secret-here",
  "ci-test-secret-that-is-at-least-32-chars",
  "ci-smoke-secret-that-is-at-least-32-chars",
  "a-very-long-secret-for-testing-purposes-at-least-32",
]);

const MIN_LENGTH: number = 32;
const HOW_TO_GENERATE: string = "Generate one with: openssl rand -base64 32";

export function isPlaceholderSecret(secret: string): boolean {
  const normalized: string = secret.trim().toLowerCase();
  return normalized.startsWith("change-me") || KNOWN_PLACEHOLDERS.has(normalized);
}

/** Returns why BETTER_AUTH_SECRET is unsafe to run with, or null when it is fine. */
export function authSecretError(secret: string): string | null {
  if (isPlaceholderSecret(secret)) {
    return `BETTER_AUTH_SECRET is still a placeholder value from the docs or examples. ${HOW_TO_GENERATE}`;
  }
  if (secret.length < MIN_LENGTH) {
    return (
      `BETTER_AUTH_SECRET must be at least ${MIN_LENGTH} characters (current length: ${secret.length}). ` +
      HOW_TO_GENERATE
    );
  }
  return null;
}

/**
 * Returns why BETTER_AUTH_SECRETS is unsafe, or null when it is fine or unset.
 * Better Auth signs with the first entry and still accepts the others, so each
 * one gets the same checks as BETTER_AUTH_SECRET. Parsed the way Better Auth
 * parses it: comma-separated "<version>:<secret>".
 */
export function authSecretsError(value: string | undefined): string | null {
  if (!value) return null;
  const entries: string[] = value.split(",");
  for (let i = 0; i < entries.length; i++) {
    const entry: string = entries[i].trim();
    const colon: number = entry.indexOf(":");
    const version: number = colon === -1 ? NaN : Number(entry.slice(0, colon));
    const secret: string = colon === -1 ? "" : entry.slice(colon + 1).trim();
    if (!Number.isInteger(version) || version < 0 || !secret) {
      return `BETTER_AUTH_SECRETS entry ${i + 1} is malformed. Expected "<version>:<secret>" entries separated by commas.`;
    }
    const error: string | null = authSecretError(secret);
    if (error) return error.replace("BETTER_AUTH_SECRET", `BETTER_AUTH_SECRETS (version ${version})`);
  }
  return null;
}
