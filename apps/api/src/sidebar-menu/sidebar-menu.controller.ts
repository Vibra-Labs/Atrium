import { Body, Controller, Get, Put, UseGuards } from "@nestjs/common";
import { ArrayMaxSize, IsArray, IsIn } from "class-validator";
import { HIDEABLE_SIDEBAR_KEYS } from "@atrium/shared";
import { AuthGuard, CurrentOrg, Roles, RolesGuard } from "../common";
import { SidebarMenuService, type SidebarMenu } from "./sidebar-menu.service";

export class UpdateSidebarMenuDto {
  @IsArray()
  @ArrayMaxSize(HIDEABLE_SIDEBAR_KEYS.length)
  @IsIn(HIDEABLE_SIDEBAR_KEYS, { each: true, message: "hidden can only hold side menu items that may be hidden" })
  hidden!: string[];
}

// The staff dashboard only; clients use the portal, which has its own menu.
@Controller("sidebar-menu")
@UseGuards(AuthGuard, RolesGuard)
@Roles("owner", "admin")
export class SidebarMenuController {
  constructor(private menu: SidebarMenuService) {}

  @Get()
  get(@CurrentOrg("id") orgId: string): Promise<SidebarMenu> {
    return this.menu.get(orgId);
  }

  @Put()
  @Roles("owner")
  update(@CurrentOrg("id") orgId: string, @Body() dto: UpdateSidebarMenuDto): Promise<SidebarMenu> {
    return this.menu.update(orgId, dto.hidden);
  }
}
