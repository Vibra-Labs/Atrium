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

export interface AuthSecretEntry {
  version: number;
  value: string;
}

/**
 * BETTER_AUTH_SECRETS parsed exactly as Better Auth 1.7 parses it
 * (parseSecretsEnv + validateSecretsArray): comma-separated
 * "<version>:<secret>", the version read with parseInt, the secret trimmed,
 * versions unique. Null when unset; throws with the reason when malformed.
 */
export function parseAuthSecrets(value: string | undefined): AuthSecretEntry[] | null {
  if (!value) return null;
  const seen: Set<number> = new Set();
  return value.split(",").map((raw: string, index: number): AuthSecretEntry => {
    const entry: string = raw.trim();
    const colon: number = entry.indexOf(":");
    const malformed: string = `BETTER_AUTH_SECRETS entry ${index + 1} is malformed. Expected "<version>:<secret>" entries separated by commas.`;
    if (colon === -1) throw new Error(malformed);
    const version: number = parseInt(entry.slice(0, colon), 10);
    if (!Number.isInteger(version) || version < 0) throw new Error(`${malformed} The version must be a non-negative integer.`);
    const secret: string = entry.slice(colon + 1).trim();
    if (!secret) throw new Error(`BETTER_AUTH_SECRETS entry ${index + 1} (version ${version}) has an empty secret.`);
    if (seen.has(version)) throw new Error(`BETTER_AUTH_SECRETS lists version ${version} more than once.`);
    seen.add(version);
    return { version, value: secret };
  });
}

/**
 * The secret Better Auth signs with right now (its ctx.context.secret): the
 * first BETTER_AUTH_SECRETS entry when that is set, else BETTER_AUTH_SECRET.
 * For code that cannot reach the auth instance; elsewhere read
 * `auth.$context` (or ctx.context in a hook) instead.
 */
export function currentAuthSecret(env: { BETTER_AUTH_SECRETS?: string; BETTER_AUTH_SECRET?: string }): string {
  const entries: AuthSecretEntry[] | null = parseAuthSecrets(env.BETTER_AUTH_SECRETS);
  if (entries) return entries[0].value;
  if (!env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is not set");
  return env.BETTER_AUTH_SECRET;
}

/**
 * Returns why BETTER_AUTH_SECRETS is unsafe, or null when it is fine or unset.
 * Better Auth signs with the first entry and still accepts the others, so each
 * one gets the same checks as BETTER_AUTH_SECRET.
 */
export function authSecretsError(value: string | undefined): string | null {
  let entries: AuthSecretEntry[] | null;
  try {
    entries = parseAuthSecrets(value);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  for (const { version, value: secret } of entries ?? []) {
    const error: string | null = authSecretError(secret);
    if (error) return error.replace("BETTER_AUTH_SECRET", `BETTER_AUTH_SECRETS (version ${version})`);
  }
  return null;
}
