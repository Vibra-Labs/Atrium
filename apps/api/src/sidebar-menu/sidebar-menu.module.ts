import { Module } from "@nestjs/common";
import { SidebarMenuController } from "./sidebar-menu.controller";
import { SidebarMenuService } from "./sidebar-menu.service";

@Module({
  controllers: [SidebarMenuController],
  providers: [SidebarMenuService],
})
export class SidebarMenuModule {}
