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
