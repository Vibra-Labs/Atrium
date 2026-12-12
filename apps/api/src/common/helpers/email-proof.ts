import type { PrismaClient } from "@atrium/database";

/** Error code for something that needs a confirmed email address first. The web app branches on it. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

export const CONFIRM_EMAIL_FIRST_MESSAGE: string =
  "Confirm your email address first. Check your inbox for the confirmation email, or resend it.";

export interface EmailProofDeps {
  prisma: Pick<PrismaClient, "user" | "member" | "invitation">;
  mail: { canSend: (organizationId?: string) => Promise<boolean> };
}

/**
 * Whether this user must confirm their email before adding a way to sign in
 * (passkey, authenticator app, API key).
 *
 * Anyone can create an account for an address they don't own. Anything such an
 * account sets up before the address is proven is removed when the real owner
 * proves it (see revokeUnprovenAccess), so it is refused up front instead.
 * Only when a confirmation email could actually be sent from somewhere: the
 * server's own provider, any workspace the user belongs to, or any workspace
 * with an open invitation to their address (a brand-new invitee belongs to no
 * workspace, and their confirmation goes out through the inviting one). Without
 * any way to send email nothing could ever be confirmed, so nothing is refused.
 */
export async function needsEmailProof(deps: EmailProofDeps, userId: string): Promise<boolean> {
  const user: { email: string; emailVerified: boolean } | null = await deps.prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (!user || user.emailVerified) return false;
  if (await deps.mail.canSend()) return true;
  const members: { organizationId: string }[] = await deps.prisma.member.findMany({
    where: { userId },
    select: { organizationId: true },
  });
  const invitations: { organizationId: string }[] = await deps.prisma.invitation.findMany({
    where: {
      email: { equals: user.email, mode: "insensitive" },
      status: "pending",
      expiresAt: { gt: new Date() },
    },
    select: { organizationId: true },
  });
  const organizationIds: Set<string> = new Set([...members, ...invitations].map((row) => row.organizationId));
  for (const organizationId of organizationIds) {
    if (await deps.mail.canSend(organizationId)) return true;
  }
  return false;
}
