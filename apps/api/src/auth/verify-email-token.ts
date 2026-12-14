import { createHmac, timingSafeEqual } from "node:crypto";

export interface VerifyEmailClaims {
  email: string;
  userId: string | null;
}

/**
 * The address a Better Auth /verify-email token confirms, read the way Better
 * Auth checks it: an HS256 JWT signed with the auth secret, not yet expired.
 * Null for anything else, including change-email tokens (they carry
 * `updateTo` and confirm a new address, not a first one).
 */
export function readVerifyEmailToken(
  token: unknown,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): VerifyEmailClaims | null {
  if (typeof token !== "string") return null;
  const parts: string[] = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  try {
    const expected: Buffer = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
    const given: Buffer = Buffer.from(signature, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const alg: unknown = (JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as { alg?: unknown }).alg;
    if (alg !== "HS256") return null;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      email?: unknown;
      userId?: unknown;
      updateTo?: unknown;
      exp?: unknown;
    };
    if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) return null;
    if (claims.updateTo !== undefined || typeof claims.email !== "string") return null;
    return { email: claims.email, userId: typeof claims.userId === "string" ? claims.userId : null };
  } catch {
    // Not JSON or not base64url: not a token Better Auth would accept either.
    return null;
  }
}
