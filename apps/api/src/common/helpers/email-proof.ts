import type { PrismaClient } from "@atrium/database";

/** Error code for something that needs a confirmed email address first. The web app branches on it. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

export const CONFIRM_EMAIL_FIRST_MESSAGE: string =
  "Confirm your email address first. Check your inbox for the confirmation email, or resend it.";

export interface EmailProofDeps {
  prisma: Pick<PrismaClient, "user" | "member">;
  mail: { canSend: (organizationId?: string) => Promise<boolean> };
}

/**
 * Whether this user must confirm their email before adding a way to sign in
 * (passkey, authenticator app, API key).
 *
 * Anyone can create an account for an address they don't own. Anything such an
 * account sets up before the address is proven is removed when the real owner
 * proves it (see revokeUnprovenAccess), so it is refused up front instead.
 * Only when a confirmation email could actually be sent: the workspace the
 * user most recently joined, or the server's own provider when they have none
 * (the same one verification emails use). Without any way to send email
 * nothing could ever be confirmed, so nothing is refused.
 */
export async function needsEmailProof(deps: EmailProofDeps, userId: string): Promise<boolean> {
  const user: { emailVerified: boolean } | null = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { emailVerified: true },
  });
  if (!user || user.emailVerified) return false;
  const member: { organizationId: string } | null = await deps.prisma.member.findFirst({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: { organizationId: true },
  });
  return deps.mail.canSend(member?.organizationId);
}
