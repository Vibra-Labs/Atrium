interface PasswordRule {
  test: (password: string) => boolean;
  /** Follows "Still needs". */
  needs: string;
  error: string;
}

const RULES: readonly PasswordRule[] = [
  { test: (p) => p.length >= 8, needs: "8 characters", error: "Password must be at least 8 characters" },
  { test: (p) => /[A-Z]/.test(p), needs: "an uppercase letter", error: "Password must contain at least one uppercase letter" },
  { test: (p) => /[a-z]/.test(p), needs: "a lowercase letter", error: "Password must contain at least one lowercase letter" },
  { test: (p) => /[0-9]/.test(p), needs: "a number", error: "Password must contain at least one number" },
  { test: (p) => /[^A-Za-z0-9]/.test(p), needs: "a special character", error: "Password must contain at least one special character" },
];

/** The first rule a new password breaks, as a message, or null when it's fine. */
export function passwordError(password: string): string | null {
  return RULES.find((rule) => !rule.test(password))?.error ?? null;
}

/** One line under the password field: every rule at first, then only what's missing. */
export function passwordHint(password: string): string {
  if (!password) return "At least 8 characters, with upper and lower case, a number and a special character.";
  const missing: string[] = RULES.filter((rule) => !rule.test(password)).map((rule) => rule.needs);
  return missing.length > 0 ? `Still needs ${missing.join(", ")}.` : "\u2713 Good password";
}
