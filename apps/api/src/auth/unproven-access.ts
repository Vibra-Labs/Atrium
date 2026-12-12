import type { PrismaClient } from "@atrium/database";

export type UnprovenAccessClient = Pick<PrismaClient, "$transaction" | "account" | "session">;

export interface RevokedAccess {
  passwords: number;
  sessions: number;
}

/**
 * Removes the password and every other session of an account whose email
 * address a magic link has just proven for the first time, keeping only the
 * session that proved it.
 *
 * Whoever holds an invite link can sign up with the invitee's address and a
 * password of their own. When the real person later signs in by magic link
 * they land in that same account, so that password may belong to someone else.
 *
 * Better Auth 1.7 already does this on /magic-link/verify; this keeps it true
 * if that ever changes. Second factors are deliberately left alone: removing
 * them would let the link alone skip 2FA.
 */
export async function revokeUnprovenAccess(
  prisma: UnprovenAccessClient,
  userId: string,
  keepSessionToken: string,
): Promise<RevokedAccess> {
  const [passwords, sessions] = await prisma.$transaction([
    prisma.account.deleteMany({ where: { userId, providerId: "credential" } }),
    prisma.session.deleteMany({ where: { userId, token: { not: keepSessionToken } } }),
  ]);
  return { passwords: passwords.count, sessions: sessions.count };
}
