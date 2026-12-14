import { Logger } from "@nestjs/common";
import type { PrismaClient } from "@atrium/database";

/** Error code for something that needs a confirmed email address first. The web app branches on it. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

export const CONFIRM_EMAIL_FIRST_MESSAGE: string =
  "Confirm your email address first. Check your inbox for the confirmation email, or resend it.";

export interface EmailProofMail {
  authEmailChannel: () => Promise<{ organizationId?: string } | null>;
}

export interface EmailProofDeps {
  prisma: Pick<PrismaClient, "user">;
  mail: EmailProofMail;
}

const logger: Logger = new Logger("EmailProof");

/**
 * Whether the email-proof rules are on: accepting an invite, and adding a
 * passkey, authenticator app or API key, need a confirmed email address.
 *
 * Anyone can create an account for an address they don't own; holding an
 * invite link doesn't prove owning the inbox either. The rules are on only when
 * the install has a trusted channel for confirmation emails
 * (MailService.authEmailChannel). Without one nothing could ever be confirmed,
 * so the rules are off. Fails closed: if the channel can't be checked, they stay on.
 */
export async function emailProofRequired(mail: EmailProofMail): Promise<boolean> {
  try {
    return (await mail.authEmailChannel()) !== null;
  } catch (err) {
    logger.warn(`Could not check the auth email channel; keeping the email-proof rules on: ${err instanceof Error ? err.message : String(err)}`);
    return true;
  }
}

/**
 * Whether this user must confirm their email before adding a way to sign in
 * (passkey, authenticator app, API key). Anything an unproven account sets up
 * is removed when the real owner proves the address (see revokeUnprovenAccess),
 * so it is refused up front instead. See emailProofRequired.
 */
export async function needsEmailProof(deps: EmailProofDeps, userId: string): Promise<boolean> {
  const user: { emailVerified: boolean } | null = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { emailVerified: true },
  });
  if (!user || user.emailVerified) return false;
  return emailProofRequired(deps.mail);
}
