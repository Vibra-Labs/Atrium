import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from "@nestjs/common";
import type { ProjectForm } from "@atrium/database";
import { AuthGuard, RolesGuard, Roles, CurrentUser, CurrentOrg, CurrentMember } from "../common";
import { FormsService, type FormRevisions } from "./forms.service";
import { CreateFormDto, SubmitFormDto } from "./forms.dto";

@Controller("forms")
@UseGuards(AuthGuard, RolesGuard)
export class FormsController {
  constructor(private forms: FormsService) {}

  @Post()
  @Roles("owner", "admin")
  create(
    @Body() dto: CreateFormDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ): Promise<ProjectForm> {
    return this.forms.create(dto, orgId, userId);
  }

  /** A client throws away an upload they didn't keep as an answer (replaced, removed, cancelled). */
  @Delete("uploads/:fileId")
  @HttpCode(204)
  discardUpload(
    @Param("fileId") fileId: string,
    @CurrentUser("id") userId: string,
    @CurrentMember("role") role: string,
    @CurrentOrg("id") orgId: string,
  ): Promise<void> {
    return this.forms.discardUpload(fileId, userId, role, orgId);
  }

  /** Every set of answers the form was given. Team only: clients see just their latest answers. */
  @Get(":id/revisions")
  @Roles("owner", "admin")
  revisions(@Param("id") id: string, @CurrentOrg("id") orgId: string): Promise<FormRevisions> {
    return this.forms.revisions(id, orgId);
  }

  @Get("project/:projectId")
  @Roles("owner", "admin")
  findForProject(@Param("projectId") projectId: string, @CurrentOrg("id") orgId: string): Promise<ProjectForm[]> {
    return this.forms.findForProject(projectId, orgId);
  }

  /** Portal: forms on a project the caller is a client on. */
  @Get("mine/:projectId")
  findMine(
    @Param("projectId") projectId: string,
    @CurrentUser("id") userId: string,
    @CurrentMember("role") role: string,
    @CurrentOrg("id") orgId: string,
  ): Promise<ProjectForm[]> {
    return this.forms.findMine(projectId, userId, role, orgId);
  }

  @Post(":id/submit")
  @HttpCode(200)
  submit(
    @Param("id") id: string,
    @Body() dto: SubmitFormDto,
    @CurrentUser("id") userId: string,
    @CurrentMember("role") role: string,
    @CurrentOrg("id") orgId: string,
  ): Promise<{ submitted: true }> {
    return this.forms.submit(id, dto.answers, userId, role, orgId, dto.basedOn);
  }

  @Delete(":id")
  @Roles("owner", "admin")
  @HttpCode(204)
  remove(@Param("id") id: string, @CurrentOrg("id") orgId: string): Promise<void> {
    return this.forms.remove(id, orgId);
  }
}
