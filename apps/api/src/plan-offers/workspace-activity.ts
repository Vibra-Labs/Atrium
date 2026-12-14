import type { PrismaService } from "../prisma/prisma.service";

export interface WorkspaceActivity {
  /** Projects with at least one client on them. */
  sharedProjects: number;
  /** Portal clients who have joined. */
  clients: number;
  updates: number;
}

/** What a workspace has done so far, for the usage card and the trial emails. */
export async function workspaceActivity(prisma: PrismaService, orgId: string): Promise<WorkspaceActivity> {
  const [sharedProjects, clients, updates] = await Promise.all([
    prisma.project.count({ where: { organizationId: orgId, isSample: false, clients: { some: {} } } }),
    prisma.member.count({ where: { organizationId: orgId, role: "member" } }),
    // The sample project's update was seeded, not written by the owner.
    prisma.projectUpdate.count({ where: { organizationId: orgId, project: { isSample: false } } }),
  ]);
  return { sharedProjects, clients, updates };
}
