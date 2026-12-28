import { Injectable } from "@nestjs/common";
import { HIDEABLE_SIDEBAR_KEYS, type SidebarItem } from "@atrium/shared";
import { PrismaService } from "../prisma/prisma.service";

export interface SidebarMenu {
  hidden: SidebarItem[];
}

const SELECT = { sidebarHidden: true } as const;

function known(keys: string[]): SidebarItem[] {
  return HIDEABLE_SIDEBAR_KEYS.filter((k) => keys.includes(k));
}

/**
 * Which side menu items are hidden. Hiding only tidies the menu; it never changes access.
 *
 * Who a choice applies to is decided here alone: everyone who works in the workspace, because it is
 * stored on the workspace's settings. A personal menu would live on Member, as dashboardHidden does.
 */
@Injectable()
export class SidebarMenuService {
  constructor(private prisma: PrismaService) {}

  async get(organizationId: string): Promise<SidebarMenu> {
    const row = await this.prisma.systemSettings.findUnique({ where: { organizationId }, select: SELECT });
    return { hidden: known(row?.sidebarHidden ?? []) };
  }

  async update(organizationId: string, hidden: string[]): Promise<SidebarMenu> {
    const sidebarHidden: SidebarItem[] = known(hidden);
    const row = await this.prisma.systemSettings.upsert({
      where: { organizationId },
      create: { organizationId, sidebarHidden },
      update: { sidebarHidden },
      select: SELECT,
    });
    return { hidden: known(row.sidebarHidden) };
  }
}
