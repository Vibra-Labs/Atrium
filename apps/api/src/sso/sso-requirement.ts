import { ROLES } from "@atrium/shared";
import type { PrismaService } from "../prisma/prisma.service";

export interface OwesSsoInput {
  /** The person's role in the workspace. */
  role: string | undefined;
  /** The workspace's "Require SSO for admins" setting. */
  requireSso: boolean;
  /** Whether the workspace's plan includes SSO (always true with billing off). */
  planAllowsSso: boolean;
  /** The workspace being used. */
  organizationId: string;
  /** The workspace whose SSO provider signed the session in, if any. */
  ssoWorkspaceId: string | null | undefined;
}

/**
 * Whether this session must be replaced by an SSO sign-in before it can use
 * the workspace. Admins only: owners are the break-glass path, and a
 * workspace whose plan lost SSO cannot hold its admins to it.
 */
export function owesSso(input: OwesSsoInput): boolean {
  return input.role === ROLES.ADMIN && input.requireSso && input.planAllowsSso && input.ssoWorkspaceId !== input.organizationId;
}

/**
 * Whether the user is an admin of any workspace that requires SSO and still
 * has it on its plan, other than the one whose SSO signed the session in. For Better Auth's organization routes, which can name
 * any workspace. A plain function so the middleware needs no extra module.
 */
export async function adminInSsoRequiringWorkspace(
  prisma: Pick<PrismaService, "member">,
  planAllowsSso: (organizationId: string) => Promise<boolean>,
  userId: string,
  ssoWorkspaceId: string | null,
): Promise<boolean> {
  const memberships: { organizationId: string }[] = await prisma.member.findMany({
    where: {
      userId,
      role: ROLES.ADMIN,
      organization: { systemSettings: { requireSso: true } },
      ...(ssoWorkspaceId ? { organizationId: { not: ssoWorkspaceId } } : {}),
    },
    select: { organizationId: true },
  });
  for (const { organizationId } of memberships) {
    if (await planAllowsSso(organizationId)) return true;
  }
  return false;
}
