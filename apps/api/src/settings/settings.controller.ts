import {
  Controller,
  Get,
  Put,
  Patch,
  Post,
  Delete,
  Body,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { SettingsService } from "./settings.service";
import { UpdateSettingsDto, SaveCustomDomainDto } from "./settings.dto";
import { AuthGuard, RolesGuard, Roles, CurrentOrg, CurrentUser, RequiresFeature } from "../common";

@Controller("settings")
@UseGuards(AuthGuard, RolesGuard)
export class SettingsController {
  constructor(private settingsService: SettingsService) {}

  @Get()
  @Roles("owner", "admin")
  getSettings(@CurrentOrg("id") orgId: string) {
    return this.settingsService.getSettings(orgId);
  }

  @Put()
  @Roles("owner")
  updateSettings(
    @CurrentOrg("id") orgId: string,
    @Body() dto: UpdateSettingsDto,
  ) {
    return this.settingsService.updateSettings(orgId, dto);
  }

  @Patch()
  @Roles("owner")
  patchSettings(
    @CurrentOrg("id") orgId: string,
    @Body() dto: UpdateSettingsDto,
  ) {
    return this.settingsService.updateSettings(orgId, dto);
  }

  // No @Roles — intentionally accessible to all authenticated users including clients
  @Get("payment-instructions")
  getPaymentInstructions(@CurrentOrg("id") orgId: string) {
    return this.settingsService.getPaymentInstructions(orgId);
  }

  @Post("test-email")
  @Roles("owner")
  testEmail(
    @CurrentOrg("id") orgId: string,
    @CurrentUser("email") userEmail: string,
  ) {
    return this.settingsService.testEmailConfig(orgId, userEmail);
  }

  @Get("custom-domain")
  @Roles("owner")
  getCustomDomain(@CurrentOrg("id") orgId: string) {
    return this.settingsService.getCustomDomain(orgId);
  }

  @Put("custom-domain")
  @Roles("owner")
  @RequiresFeature("custom_domain")
  saveCustomDomain(
    @CurrentOrg("id") orgId: string,
    @Body() dto: SaveCustomDomainDto,
  ) {
    return this.settingsService.saveCustomDomain(orgId, dto.domain);
  }

  @Delete("custom-domain")
  @Roles("owner")
  removeCustomDomain(@CurrentOrg("id") orgId: string) {
    return this.settingsService.removeCustomDomain(orgId);
  }

  // POST: a successful check marks the domain verified.
  @Post("custom-domain/verify")
  @Roles("owner")
  // Each check does DNS lookups, so it gets a tighter limit than the global one.
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  verifyCustomDomain(@CurrentOrg("id") orgId: string) {
    return this.settingsService.verifyCustomDomain(orgId);
  }
}
