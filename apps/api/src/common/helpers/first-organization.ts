import type { PrismaClient } from "@atrium/database";

/**
 * The instance's first workspace: the earliest created, ties broken by id.
 * On a self-hosted install it is the operator's own (whoever installed it
 * signed up first), so a few instance-wide rules trust it: private SMTP hosts
 * (smtpAllowsPrivateHosts) and the auth email fallback (MailService.authEmailChannel).
 * Null when there is no workspace yet.
 */
export async function firstOrganizationId(prisma: Pick<PrismaClient, "organization">): Promise<string | null> {
  const first: { id: string } | null = await prisma.organization.findFirst({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  return first?.id ?? null;
}
