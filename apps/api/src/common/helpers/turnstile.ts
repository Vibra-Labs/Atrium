import { Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The header a signup carries its Turnstile token in, to Better Auth's /sign-up/email. */
export const TURNSTILE_HEADER = "x-turnstile-token";
const logger = new Logger("Turnstile");

/** Cloudflare Turnstile guards signup only when both keys are set; otherwise nothing changes. */
export function turnstileEnabled(config: ConfigService): boolean {
  return Boolean(config.get<string>("TURNSTILE_SITE_KEY") && config.get<string>("TURNSTILE_SECRET_KEY"));
}

/**
 * True when Cloudflare confirms the token. A missing token, a rejection, or an
 * unreachable Cloudflare all count as a failure: signup fails closed.
 */
export async function verifyTurnstile(
  secret: string,
  token: string | undefined,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (!token) return false;
  // No remoteip: behind `trust proxy` the client controls X-Forwarded-For.
  const form = new URLSearchParams({ secret, response: token });
  try {
    const res: Response = await fetchFn(SITEVERIFY_URL, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      logger.warn(`Turnstile siteverify returned HTTP ${res.status}`);
      return false;
    }
    const result: { success?: boolean } = await res.json();
    return result.success === true;
  } catch (err) {
    logger.error("Turnstile siteverify failed", err);
    return false;
  }
}
