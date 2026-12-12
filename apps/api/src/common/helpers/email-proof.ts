import type { PrismaClient } from "@atrium/database";

/** Error code for something that needs a confirmed email address first. The web app branches on it. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

export const CONFIRM_EMAIL_FIRST_MESSAGE: string =
  "Confirm your email address first. Check your inbox for the confirmation email, or resend it.";

export interface EmailProofDeps {
  prisma: Pick<PrismaClient, "user">;
  mail: { canSendAuthEmail: (to: string, userId?: string) => Promise<boolean> };
}

/**
 * Whether this user must confirm their email before adding a way to sign in
 * (passkey, authenticator app, API key).
 *
 * Anyone can create an account for an address they don't own. Anything such an
 * account sets up before the address is proven is removed when the real owner
 * proves it (see revokeUnprovenAccess), so it is refused up front instead.
 * Only when a confirmation email could actually be delivered to them under the
 * rules for emails that carry a sign-in token (MailService.authEmailSender,
 * which the confirmation email itself goes out through). When none could be,
 * nothing could ever be confirmed, so nothing is refused.
 */
export async function needsEmailProof(deps: EmailProofDeps, userId: string): Promise<boolean> {
  const user: { email: string; emailVerified: boolean } | null = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (!user || user.emailVerified) return false;
  return deps.mail.canSendAuthEmail(user.email, userId);
}
