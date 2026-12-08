import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, UseGuards } from "@nestjs/common";
import type { FormTemplate } from "@atrium/database";
import { AuthGuard, RolesGuard, Roles, CurrentUser, CurrentOrg } from "../common";
import { FormTemplatesService } from "./form-templates.service";
import { FormContentDto } from "./forms.dto";

@Controller("form-templates")
@UseGuards(AuthGuard, RolesGuard)
@Roles("owner", "admin")
export class FormTemplatesController {
  constructor(private templates: FormTemplatesService) {}

  @Get()
  list(@CurrentOrg("id") orgId: string): Promise<FormTemplate[]> {
    return this.templates.list(orgId);
  }

  @Post()
  create(
    @Body() dto: FormContentDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ): Promise<FormTemplate> {
    return this.templates.create(dto, orgId, userId);
  }

  @Put(":id")
  update(@Param("id") id: string, @Body() dto: FormContentDto, @CurrentOrg("id") orgId: string): Promise<FormTemplate> {
    return this.templates.update(id, dto, orgId);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id") id: string, @CurrentOrg("id") orgId: string): Promise<void> {
    return this.templates.remove(id, orgId);
  }
}
