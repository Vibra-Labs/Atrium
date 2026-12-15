import type { Prisma } from "@atrium/database";
import { DEFAULT_BRANDING, type GettingStarted } from "@atrium/shared";
import type { PrismaService } from "../prisma/prisma.service";
import { PORTAL_INVITATION_ROLE } from "../clients/invitations";
import { DAY_MS } from "../common/helpers/local-time";

/** Older workspaces were set up before the checklist existed; it would only nag them. */
const NEW_WORKSPACE_DAYS = 30;

/** Colours a workspace has without choosing one: the current default and the schema's old one. */
const DEFAULT_COLORS: string[] = [DEFAULT_BRANDING.primaryColor, "#2563eb"].map((c) => c.toLowerCase());

/** A client was invited (pending, accepted or expired; a null role is a portal invite too) or has joined. */
export function clientInvitedWhere(): Prisma.OrganizationWhereInput {
  return {
    OR: [{ invitations: { some: PORTAL_INVITATION_ROLE } }, { members: { some: { role: "member" } } }],
  };
}

/** Which first steps a workspace has done. The sample project doesn't count as the owner's work. */
export async function gettingStarted(prisma: PrismaService, orgId: string, now: Date = new Date()): Promise<GettingStarted> {
  const [org, projects, clients, files, updates, branding] = await Promise.all([
    prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { createdAt: true } }),
    prisma.project.count({ where: { organizationId: orgId, isSample: false } }),
    prisma.organization.count({ where: { id: orgId, ...clientInvitedWhere() } }),
    prisma.file.count({ where: { organizationId: orgId, formUpload: false, project: { isSample: false } } }),
    prisma.projectUpdate.count({ where: { organizationId: orgId, project: { isSample: false } } }),
    prisma.branding.findUnique({
      where: { organizationId: orgId },
      select: { logoKey: true, logoUrl: true, primaryColor: true },
    }),
  ]);
  const customColor: boolean =
    !!branding?.primaryColor && !DEFAULT_COLORS.includes(branding.primaryColor.toLowerCase());
  return {
    project: projects > 0,
    client: clients > 0,
    shared: files + updates > 0,
    branding: !!branding?.logoKey || !!branding?.logoUrl || customColor,
    newWorkspace: org.createdAt.getTime() > now.getTime() - NEW_WORKSPACE_DAYS * DAY_MS,
  };
}
