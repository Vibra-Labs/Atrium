import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@atrium/database";

/** Verification-table marker for a reset link a workspace admin asked for: `admin-reset:<token>` → issuing workspace id. */
const MARKER_PREFIX: string = "admin-reset:";

export type WorkspaceTieClient = Pick<PrismaClient, "member" | "invitation">;
export type AdminResetClient = WorkspaceTieClient & Pick<PrismaClient, "verification" | "user">;

export const OTHER_WORKSPACE_MESSAGE: string =
  "This person also belongs to, or is invited to, another workspace, so their password can't be reset from here. " +
  'They can use "Forgot password" on the sign-in page.';

/**
 * Whether the person is a member of, or has an open invitation to, any
 * workspace other than this one. A password is account-wide, so a reset handed
 * to this workspace's admin would also open those.
 */
export async function tiedToOtherWorkspace(
  prisma: WorkspaceTieClient,
  user: { id: string; email: string },
  organizationId: string,
): Promise<boolean> {
  const member: { id: string } | null = await prisma.member.findFirst({
    where: { userId: user.id, organizationId: { not: organizationId } },
    select: { id: true },
  });
  if (member) return true;
  const invitation: { id: string } | null = await prisma.invitation.findFirst({
    where: {
      email: { equals: user.email, mode: "insensitive" },
      organizationId: { not: organizationId },
      status: "pending",
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  return invitation !== null;
}

/** Remembers that this reset token came from an admin of `organizationId`, until it expires. */
export async function recordAdminReset(
  prisma: Pick<PrismaClient, "verification">,
  token: string,
  organizationId: string,
  expiresAt: Date,
): Promise<void> {
  await prisma.verification.create({
    data: { id: randomUUID(), identifier: `${MARKER_PREFIX}${token}`, value: organizationId, expiresAt },
  });
}

/**
 * Whether an admin-issued reset token may still be used. The check made when
 * the link was issued can go stale within its hour: the person may since have
 * joined, or been invited to, another workspace. Tokens a person asked for
 * themselves ("Forgot password") carry no marker and are always allowed.
 */
export async function adminResetStillAllowed(prisma: AdminResetClient, token: string): Promise<boolean> {
  const marker: { value: string } | null = await prisma.verification.findFirst({
    where: { identifier: `${MARKER_PREFIX}${token}`, expiresAt: { gt: new Date() } },
    select: { value: true },
  });
  if (!marker) return true;
  const reset: { value: string } | null = await prisma.verification.findFirst({
    where: { identifier: `reset-password:${token}` },
    select: { value: true },
  });
  if (!reset) return true; // Better Auth refuses the unknown token itself.
  const user: { id: string; email: string } | null = await prisma.user.findUnique({
    where: { id: reset.value },
    select: { id: true, email: true },
  });
  if (!user) return true;
  return !(await tiedToOtherWorkspace(prisma, user, marker.value));
}

/**
 * Whether this reset token was asked for by a workspace admin. Such a link
 * may have been handed to the admin (when no trusted channel could email it),
 * so using it proves nothing about owning the inbox. Unlike
 * adminResetStillAllowed, an expired marker still counts.
 */
export async function isAdminResetLink(prisma: Pick<PrismaClient, "verification">, token: string): Promise<boolean> {
  const marker: { id: string } | null = await prisma.verification.findFirst({
    where: { identifier: `${MARKER_PREFIX}${token}` },
    select: { id: true },
  });
  return marker !== null;
}

/**
 * The token a /reset-password request will use, picked exactly as Better Auth
 * picks it (`ctx.body.token || ctx.query?.token`), so an empty body token
 * cannot make this check look at a different token than Better Auth does.
 */
export function resetPasswordToken(body: unknown, query: unknown): unknown {
  const fromBody: unknown = (body as { token?: unknown } | null | undefined)?.token;
  const fromQuery: unknown = (query as { token?: unknown } | null | undefined)?.token;
  return fromBody || fromQuery;
}
