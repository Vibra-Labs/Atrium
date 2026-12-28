import { describe, expect, it, mock } from "bun:test";
import { SidebarMenuService } from "./sidebar-menu.service";

function build(row: { sidebarHidden: string[] } | null = { sidebarHidden: [] }) {
  const prisma = {
    systemSettings: {
      findUnique: mock(() => Promise.resolve(row)),
      upsert: mock(({ update }: { update: { sidebarHidden: string[] } }) => Promise.resolve(update)),
    },
  };
  return { service: new SidebarMenuService(prisma as never), prisma };
}

describe("SidebarMenuService", () => {
  it("returns what the workspace hides", async () => {
    const { service, prisma } = build({ sidebarHidden: ["reports"] });
    expect(await service.get("org-1")).toEqual({ hidden: ["reports"] });
    expect(prisma.systemSettings.findUnique).toHaveBeenCalledWith({
      where: { organizationId: "org-1" },
      select: { sidebarHidden: true },
    });
  });

  it("hides nothing in a workspace with no settings yet", async () => {
    const { service } = build(null);
    expect(await service.get("org-1")).toEqual({ hidden: [] });
  });

  it("never returns Overview, Settings or an item that no longer exists as hidden", async () => {
    const { service } = build({ sidebarHidden: ["overview", "settings", "oldPage", "calendar"] });
    expect(await service.get("org-1")).toEqual({ hidden: ["calendar"] });
  });

  it("saves the hidden items without duplicates, for that workspace only", async () => {
    const { service, prisma } = build();
    expect(await service.update("org-1", ["reports", "reports", "calendar"])).toEqual({ hidden: ["calendar", "reports"] });
    expect(prisma.systemSettings.upsert).toHaveBeenCalledWith({
      where: { organizationId: "org-1" },
      create: { organizationId: "org-1", sidebarHidden: ["calendar", "reports"] },
      update: { sidebarHidden: ["calendar", "reports"] },
      select: { sidebarHidden: true },
    });
  });
});
