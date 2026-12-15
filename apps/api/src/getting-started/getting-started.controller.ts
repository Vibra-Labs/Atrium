import { Controller, Get, UseGuards } from "@nestjs/common";
import type { GettingStarted } from "@atrium/shared";
import { AuthGuard, RolesGuard, Roles, CurrentOrg } from "../common";
import { PrismaService } from "../prisma/prisma.service";
import { gettingStarted } from "./getting-started";

// The staff dashboard's checklist; clients use the portal.
@Controller("getting-started")
@UseGuards(AuthGuard, RolesGuard)
@Roles("owner", "admin")
export class GettingStartedController {
  constructor(private prisma: PrismaService) {}

  @Get()
  get(@CurrentOrg("id") orgId: string): Promise<GettingStarted> {
    return gettingStarted(this.prisma, orgId);
  }
}
