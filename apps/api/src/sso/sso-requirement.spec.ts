import { describe, expect, it } from "bun:test";
import { adminInSsoRequiringWorkspace, owesSso } from "./sso-requirement";

describe("owesSso", () => {
  const base = { role: "admin", requireSso: true, planAllowsSso: true, organizationId: "org1", ssoWorkspaceId: null };

  it("is owed by an admin of a requiring workspace on a non-SSO session", () => {
    expect(owesSso(base)).toBe(true);
  });

  it("is not owed on a session from this workspace's SSO provider", () => {
    expect(owesSso({ ...base, ssoWorkspaceId: "org1" })).toBe(false);
  });

  it("is owed on a session from another workspace's SSO provider", () => {
    expect(owesSso({ ...base, ssoWorkspaceId: "org2" })).toBe(true);
  });

  it("is never owed by an owner, so an owner can always get in", () => {
    expect(owesSso({ ...base, role: "owner" })).toBe(false);
  });

  it("is not owed by a portal client", () => {
    expect(owesSso({ ...base, role: "member" })).toBe(false);
  });

  it("is not owed when the workspace does not require it or its plan lost SSO", () => {
    expect(owesSso({ ...base, requireSso: false })).toBe(false);
    expect(owesSso({ ...base, planAllowsSso: false })).toBe(false);
  });
});

describe("adminInSsoRequiringWorkspace", () => {
  function prisma(orgIds: string[]) {
    const calls: unknown[] = [];
    return {
      calls,
      client: {
        member: {
          findMany: async (args: unknown) => {
            calls.push(args);
            return orgIds.map((organizationId: string) => ({ organizationId }));
          },
        },
      },
    };
  }

  it("looks only at admin memberships of workspaces requiring SSO", async () => {
    const p = prisma([]);
    expect(await adminInSsoRequiringWorkspace(p.client as never, async () => true, "u1", null)).toBe(false);
    expect(p.calls[0]).toEqual({
      where: { userId: "u1", role: "admin", organization: { systemSettings: { requireSso: true } } },
      select: { organizationId: true },
    });
  });

  it("leaves out the workspace whose SSO provider signed the session in", async () => {
    const p = prisma([]);
    await adminInSsoRequiringWorkspace(p.client as never, async () => true, "u1", "org1");
    expect(p.calls[0]).toEqual({
      where: {
        userId: "u1",
        role: "admin",
        organization: { systemSettings: { requireSso: true } },
        organizationId: { not: "org1" },
      },
      select: { organizationId: true },
    });
  });

  it("counts a requiring workspace whose plan still has SSO", async () => {
    const p = prisma(["org1", "org2"]);
    expect(await adminInSsoRequiringWorkspace(p.client as never, async (id: string) => id === "org2", "u1", null)).toBe(true);
  });

  it("ignores requiring workspaces that lost SSO on their plan", async () => {
    const p = prisma(["org1"]);
    expect(await adminInSsoRequiringWorkspace(p.client as never, async () => false, "u1", null)).toBe(false);
  });
});
