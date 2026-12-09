import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { TasksService } from "./tasks.service";
import {
  CreateTaskDto,
  CreateClientTaskDto,
  UpdateTaskDto,
  ReorderTasksDto,
  CastVoteDto,
  TaskListQueryDto,
} from "./tasks.dto";
import {
  AuthGuard,
  RolesGuard,
  Roles,
  CurrentUser,
  CurrentOrg,
  CurrentMember,
  isPrivilegedRole,
  PaginationQueryDto,
  contentDisposition,
  toCsv,
} from "../common";
import type { CsvColumn } from "../common";

@Controller("tasks")
@UseGuards(AuthGuard, RolesGuard)
export class TasksController {
  constructor(private tasksService: TasksService) {}

  @Post()
  @Roles("owner", "admin")
  create(
    @Body() dto: CreateTaskDto,
    @Query("projectId") projectId: string,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    if (!projectId) throw new BadRequestException("projectId is required");
    return this.tasksService.create(dto, projectId, orgId, userId);
  }

  // Client-facing endpoint — no @Roles, authorization handled in service
  @Post("mine")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  createForClient(
    @Body() dto: CreateClientTaskDto,
    @Query("projectId") projectId: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
  ) {
    if (!projectId) throw new BadRequestException("projectId is required");
    return this.tasksService.createForClient(dto, projectId, userId, orgId);
  }

  @Get("project/:projectId")
  @Roles("owner", "admin")
  findByProject(
    @Param("projectId") projectId: string,
    @CurrentOrg("id") orgId: string,
    @Query() query: TaskListQueryDto,
  ) {
    return this.tasksService.findByProject(
      projectId,
      orgId,
      query.page,
      query.limit,
      query.status,
    );
  }

  @Get("mine/:projectId")
  findByProjectForClient(
    @Param("projectId") projectId: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
    @Query() pagination: PaginationQueryDto,
    @CurrentMember("role") role?: string,
  ) {
    const isPrivileged = isPrivilegedRole(role);
    return this.tasksService.findByProjectForClient(
      projectId,
      userId,
      orgId,
      pagination.page,
      pagination.limit,
      isPrivileged,
    );
  }

  @Get("project/:projectId/export")
  @Roles("owner", "admin")
  async exportCsv(
    @Param("projectId") projectId: string,
    @CurrentOrg("id") orgId: string,
    @Res() res: Response,
  ) {
    const data = await this.tasksService.exportByProject(projectId, orgId);
    const columns: CsvColumn<(typeof data)[0]>[] = [
      { header: "Title", value: (r) => r.title },
      { header: "Type", value: (r) => r.type },
      { header: "Status", value: (r) => r.status },
      { header: "Due Date", value: (r) => r.dueDate?.toISOString().split("T")[0] },
      { header: "Description", value: (r) => r.description },
      { header: "Created At", value: (r) => r.createdAt.toISOString().split("T")[0] },
    ];
    const csv = toCsv(columns, data);
    res.setHeader("Content-Type", "text/csv");
    res.setHeader("Content-Disposition", contentDisposition("tasks.csv"));
    res.send(csv);
  }

  @Post(":id/vote")
  vote(
    @Param("id") id: string,
    @Body() dto: CastVoteDto,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.tasksService.vote(id, dto.optionId, userId, orgId);
  }

  @Post(":id/close")
  @Roles("owner", "admin")
  closeVoting(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.tasksService.closeVoting(id, orgId);
  }

  // Client cancels their own open request
  @Patch(":id/cancel")
  cancelClientTask(
    @Param("id") id: string,
    @CurrentUser("id") userId: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.tasksService.cancelClientTask(id, userId, orgId);
  }

  @Put("reorder")
  @Roles("owner", "admin")
  reorder(
    @Body() dto: ReorderTasksDto,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.tasksService.reorder(dto.taskIds, orgId);
  }

  @Put(":id")
  @Roles("owner", "admin")
  update(
    @Param("id") id: string,
    @Body() dto: UpdateTaskDto,
    @CurrentOrg("id") orgId: string,
    @CurrentUser("id") userId: string,
  ) {
    return this.tasksService.update(id, dto, orgId, userId);
  }

  @Delete(":id")
  @Roles("owner", "admin")
  remove(
    @Param("id") id: string,
    @CurrentOrg("id") orgId: string,
  ) {
    return this.tasksService.remove(id, orgId);
  }
}
