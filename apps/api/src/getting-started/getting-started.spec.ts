import { describe, expect, it, mock } from "bun:test";
import { gettingStarted } from "./getting-started";

const NOW = new Date("2026-12-14T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface Counts {
  createdAt?: Date;
  projects?: number;
  clients?: number;
  files?: number;
  updates?: number;
  branding?: { logoKey: string | null; logoUrl: string | null; primaryColor: string | null } | null;
}

function build(c: Counts = {}) {
  return {
    organization: {
      count: mock((_a: unknown) => Promise.resolve(c.clients ?? 0)),
      findUniqueOrThrow: mock((_a: unknown) => Promise.resolve({ createdAt: c.createdAt ?? NOW })),
    },
    project: { count: mock((_a: unknown) => Promise.resolve(c.projects ?? 0)) },
    file: { count: mock((_a: unknown) => Promise.resolve(c.files ?? 0)) },
    projectUpdate: { count: mock((_a: unknown) => Promise.resolve(c.updates ?? 0)) },
    branding: { findUnique: mock((_a: unknown) => Promise.resolve(c.branding ?? null)) },
  };
}

describe("gettingStarted", () => {
  it("is all false for a brand-new workspace", async () => {
    expect(await gettingStarted(build() as never, "org1", NOW)).toEqual({
      project: false,
      client: false,
      shared: false,
      branding: false,
      newWorkspace: true,
    });
  });

  it("ignores the sample project when counting projects, files and updates", async () => {
    const prisma = build();
    await gettingStarted(prisma as never, "org1");
    expect(prisma.project.count.mock.calls[0][0]).toEqual({ where: { organizationId: "org1", isSample: false } });
    expect(prisma.file.count.mock.calls[0][0]).toEqual({
      where: { organizationId: "org1", formUpload: false, project: { isSample: false } },
    });
    expect(prisma.projectUpdate.count.mock.calls[0][0]).toEqual({
      where: { organizationId: "org1", project: { isSample: false } },
    });
  });

  it("ticks each item off from existing data", async () => {
    const prisma = build({
      projects: 1,
      clients: 1,
      updates: 1,
      branding: { logoKey: "logo.png", logoUrl: null, primaryColor: null },
    });
    expect(await gettingStarted(prisma as never, "org1", NOW)).toEqual({
      project: true,
      client: true,
      shared: true,
      branding: true,
      newWorkspace: true,
    });
  });

  it("counts a pending invitation as an invited client", async () => {
    const prisma = build();
    await gettingStarted(prisma as never, "org1");
    expect(prisma.organization.count.mock.calls[0][0]).toEqual({
      where: {
        id: "org1",
        OR: [{ invitations: { some: { OR: [{ role: "member" }, { role: null }] } } }, { members: { some: { role: "member" } } }],
      },
    });
  });

  it("doesn't count the default colour as branding, but counts a chosen one", async () => {
    const noLogo = { logoKey: null, logoUrl: null };
    const atDefault = await gettingStarted(build({ branding: { ...noLogo, primaryColor: "#006B68" } }) as never, "o");
    const oldDefault = await gettingStarted(build({ branding: { ...noLogo, primaryColor: "#2563eb" } }) as never, "o");
    const chosen = await gettingStarted(build({ branding: { ...noLogo, primaryColor: "#ff5500" } }) as never, "o");
    expect(atDefault.branding).toBe(false);
    expect(oldDefault.branding).toBe(false);
    expect(chosen.branding).toBe(true);
  });

  it("is only for workspaces under 30 days old", async () => {
    const young = await gettingStarted(build({ createdAt: new Date(NOW.getTime() - 29 * DAY_MS) }) as never, "o", NOW);
    const old = await gettingStarted(build({ createdAt: new Date(NOW.getTime() - 31 * DAY_MS) }) as never, "o", NOW);
    expect(young.newWorkspace).toBe(true);
    expect(old.newWorkspace).toBe(false);
  });
});
