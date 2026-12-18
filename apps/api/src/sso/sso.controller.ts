import { Body, Controller, Delete, Get, Post, Put, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentOrg, CurrentUser, RequiresFeature, Roles, RolesGuard } from "../common";
import { SsoService } from "./sso.service";
import type { SsoState } from "./sso.service";
import { SaveSsoProviderDto, SetSsoGroupRuleDto, SetSsoRequirementDto } from "./sso.dto";

/** The workspace's single sign-on provider. Owner only, and a Pro feature on hosted Atrium. */
@Controller("sso")
@UseGuards(AuthGuard, RolesGuard)
@Roles("owner")
@RequiresFeature("sso")
export class SsoController {
  constructor(private service: SsoService) {}

  @Get()
  get(@CurrentOrg("id") organizationId: string): Promise<SsoState> {
    return this.service.getState(organizationId);
  }

  @Put()
  save(
    @Body() body: SaveSsoProviderDto,
    @CurrentOrg("id") organizationId: string,
    @CurrentUser("id") userId: string,
  ): Promise<SsoState> {
    return this.service.saveProvider(organizationId, userId, body);
  }

  @Delete()
  remove(@CurrentOrg("id") organizationId: string, @CurrentUser("id") userId: string): Promise<SsoState> {
    return this.service.removeProvider(organizationId, userId);
  }

  @Post("verify-domain")
  verifyDomain(@CurrentOrg("id") organizationId: string): Promise<SsoState & { reason?: string }> {
    return this.service.verifyDomain(organizationId);
  }

  @Put("requirement")
  setRequirement(
    @Body() body: SetSsoRequirementDto,
    @CurrentOrg("id") organizationId: string,
    @CurrentUser("id") userId: string,
  ): Promise<SsoState> {
    return this.service.setRequirement(organizationId, userId, body.required);
  }

  @Put("group-rule")
  setGroupRule(
    @Body() body: SetSsoGroupRuleDto,
    @CurrentOrg("id") organizationId: string,
    @CurrentUser("id") userId: string,
  ): Promise<SsoState> {
    return this.service.setGroupRule(organizationId, userId, body.group, body.claim);
  }
}
