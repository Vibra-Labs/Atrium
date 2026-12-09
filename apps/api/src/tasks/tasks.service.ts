import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
} from "@nestjs/common";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { ActivityService } from "../activity/activity.service";
import { paginationArgs, paginatedResponse } from "../common";
import { CreateTaskDto, CreateClientTaskDto, UpdateTaskDto } from "./tasks.dto";

@Injectable()
export class TasksService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private activityService: ActivityService,
    @InjectPinoLogger(TasksService.name) private readonly logger: PinoLogger,
  ) {}

  /** `actorId` is whoever created it, reported to integrations; null when nobody did. */
  async create(dto: CreateTaskDto, projectId: string, orgId: string, actorId: string | null, requestedById?: string) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId: orgId },
    });
    if (!project) throw new NotFoundException("Project not found");

    const maxOrder = await this.prisma.task.aggregate({
      where: { projectId, organizationId: orgId },
      _max: { order: true },
    });
    const order = (maxOrder._max.order ?? -1) + 1;

    const isDecision = dto.type === "decision";

    if (isDecision) {
      if (!dto.question) throw new BadRequestException("Question is required for decision tasks");
      if (!dto.options || dto.options.length < 2) {
        throw new BadRequestException("Decision tasks require at least 2 options");
      }
    }

    const task = await this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        status: "open",
        requestedById: requestedById ?? null,
        order,
        type: isDecision ? "decision" : "checkbox",
        question: isDecision ? dto.question : undefined,
        projectId,
        organizationId: orgId,
        ...(isDecision && dto.options
          ? {
              options: {
                create: dto.options.map((opt, idx) => ({
                  label: opt.label,
                  order: idx,
                })),
              },
            }
          : {}),
      },
      include: {
        options: isDecision ? { orderBy: { order: "asc" as const } } : false,
      },
    });

    this.notifications.notifyTaskCreated(
      projectId,
      dto.title,
      { taskId: task.id, actorId },
      dto.dueDate ? new Date(dto.dueDate) : undefined,
    );

    return task;
  }

  /**
   * Create a task on behalf of a portal client.
   * Validates that the caller is assigned to the project.
   * Only checkbox tasks allowed.
   */
  async createForClient(
    dto: CreateClientTaskDto,
    projectId: string,
    userId: string,
    orgId: string,
  ) {
    const assignment = await this.prisma.projectClient.findFirst({
      where: { projectId, userId, project: { organizationId: orgId } },
      include: { user: { select: { name: true } } },
    });
    if (!assignment) throw new ForbiddenException("Not assigned to this project");

    const maxOrder = await this.prisma.task.aggregate({
      where: { projectId, organizationId: orgId },
      _max: { order: true },
    });
    const order = (maxOrder._max.order ?? -1) + 1;

    const task = await this.prisma.task.create({
      data: {
        title: dto.title,
        description: dto.description,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
        status: "open",
        requestedById: userId,
        order,
        type: "checkbox",
        projectId,
        organizationId: orgId,
      },
    });

    this.notifications.notifyClientRequestCreated(
      projectId,
      orgId,
      dto.title,
      assignment.user.name,
      { taskId: task.id, actorId: userId },
    );

    return task;
  }

  async findByProject(
    projectId: string,
    orgId: string,
    page = 1,
    limit = 20,
    status?: string,
  ) {
    const statusFilter =
      status === "active"
        ? { status: { in: ["open", "in_progress"] } }
        : status && status !== "all"
        ? { status }
        : {};
    // Internal tasks (from before a potential contract was won) show in the Internal tab only.
    const where = { projectId, organizationId: orgId, internal: false, ...statusFilter };
    const [data, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        include: {
          options: {
            orderBy: { order: "asc" },
            include: {
              _count: { select: { votes: true } },
            },
          },
          labels: { include: { label: true } },
          requester: { select: { id: true, name: true, image: true } },
          assignee: { select: { id: true, name: true, image: true } },
          _count: { select: { votes: true, comments: true } },
        },
        orderBy: { order: "asc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.task.count({ where }),
    ]);

    // Only look up memberships for requesters actually present on this page
    const requesterIds = Array.from(
      new Set(data.map((t) => t.requestedById).filter((id): id is string => !!id)),
    );
    const members = requesterIds.length
      ? await this.prisma.member.findMany({
          where: { organizationId: orgId, userId: { in: requesterIds } },
          select: { userId: true },
        })
      : [];
    const memberUserIds = new Set(members.map((m) => m.userId));

    const enriched = data.map((task) => ({
      ...task,
      isClientRequest: task.requestedById ? !memberUserIds.has(task.requestedById) : false,
    }));

    return paginatedResponse(enriched, total, page, limit);
  }

  async findByProjectForClient(
    projectId: string,
    userId: string,
    orgId: string,
    page = 1,
    limit = 20,
    isPrivileged = false,
  ) {
    if (!isPrivileged) {
      const assignment = await this.prisma.projectClient.findFirst({
        where: { projectId, userId, project: { organizationId: orgId } },
      });
      if (!assignment) {
        throw new ForbiddenException("Not assigned to this project");
      }
    }

    const where = { projectId, organizationId: orgId, internal: false };
    const [data, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        include: {
          options: {
            orderBy: { order: "asc" },
            include: {
              _count: { select: { votes: true } },
            },
          },
          votes: {
            where: { userId },
            select: { optionId: true },
          },
          labels: { include: { label: true } },
          requester: { select: { id: true, name: true, image: true } },
          assignee: { select: { id: true, name: true, image: true } },
          _count: { select: { votes: true, comments: { where: { internal: false } } } },
        },
        orderBy: { order: "asc" },
        ...paginationArgs(page, limit),
      }),
      this.prisma.task.count({ where }),
    ]);

    const clientCount = await this.prisma.projectClient.count({ where: { projectId } });

    const sanitized = data.map((task) => {
      if (task.type === "decision" && !task.closedAt && task.options) {
        const allVoted = task._count.votes >= clientCount;
        if (!allVoted) {
          return {
            ...task,
            options: task.options.map((opt) => ({
              ...opt,
              _count: { votes: 0 },
            })),
            _count: { votes: 0, comments: task._count.comments },
          };
        }
      }
      return task;
    });

    return paginatedResponse(sanitized, total, page, limit);
  }

  async exportByProject(projectId: string, orgId: string) {
    return this.prisma.task.findMany({
      where: { projectId, organizationId: orgId, internal: false },
      orderBy: { order: "asc" },
    });
  }

  async vote(taskId: string, optionId: string, userId: string, orgId: string) {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, organizationId: orgId, type: "decision", internal: false },
      include: { options: true },
    });
    if (!task) throw new NotFoundException("Decision task not found");
    if (task.closedAt) throw new BadRequestException("Voting is closed");

    const assignment = await this.prisma.projectClient.findFirst({
      where: { projectId: task.projectId, userId },
    });
    if (!assignment) {
      throw new ForbiddenException("Not assigned to this project");
    }

    const option = task.options.find((o) => o.id === optionId);
    if (!option) throw new BadRequestException("Invalid option");

    const vote = await this.prisma.decisionVote.upsert({
      where: { taskId_userId: { taskId, userId } },
      create: { optionId, taskId, userId },
      update: { optionId },
    });

    this.activityService
      .create({
        type: "decision_vote",
        action: "voted",
        actorId: userId,
        targetId: taskId,
        targetTitle: task.question || task.title,
        detail: option.label,
        projectId: task.projectId,
        organizationId: orgId,
      })
      .catch((err) => this.logger.warn({ err }, "Failed to log decision vote activity"));

    return vote;
  }

  async closeVoting(taskId: string, orgId: string) {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, organizationId: orgId, type: "decision" },
    });
    if (!task) throw new NotFoundException("Decision task not found");
    if (task.closedAt) throw new BadRequestException("Voting is already closed");
    if (task.status === "cancelled") throw new BadRequestException("Cannot close voting on a cancelled task");

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: { closedAt: new Date(), status: "done" },
      include: {
        options: {
          orderBy: { order: "asc" },
          include: {
            _count: { select: { votes: true } },
          },
        },
      },
    });

    // Internal tasks are hidden from clients, so they aren't told about them.
    if (!task.internal) this.notifications.notifyDecisionClosed(taskId);

    this.activityService
      .create({
        type: "decision_closed",
        action: "closed",
        actorId: "system",
        targetId: taskId,
        targetTitle: task.question || task.title,
        projectId: task.projectId,
        organizationId: orgId,
        internal: task.internal,
      })
      .catch((err) => this.logger.warn({ err }, "Failed to log decision closed activity"));

    return updated;
  }

  /** `actorId` is whoever made the change, reported to integrations; null when nobody did. */
  async update(id: string, dto: UpdateTaskDto, orgId: string, actorId: string | null) {
    const task = await this.prisma.task.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!task) throw new NotFoundException("Task not found");

    // assigneeId: null = unassign, non-empty string = assign, empty string = reject
    if (dto.assigneeId === "") {
      throw new BadRequestException("assigneeId cannot be empty");
    }
    if (dto.assigneeId) {
      const member = await this.prisma.member.findFirst({
        where: {
          userId: dto.assigneeId,
          organizationId: orgId,
          role: { in: ["owner", "admin"] },
        },
      });
      if (!member) throw new BadRequestException("Assignee must be an agency member (owner or admin)");
    }

    const updated = await this.prisma.task.update({
      where: { id },
      data: {
        title: dto.title,
        description: dto.description,
        dueDate: dto.dueDate !== undefined ? (dto.dueDate ? new Date(dto.dueDate) : null) : undefined,
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.assigneeId !== undefined ? { assigneeId: dto.assigneeId } : {}),
      },
    });

    if (dto.status && dto.status !== task.status && !task.internal) {
      this.notifications.notifyTaskStatusChanged(
        task.id,
        task.title,
        task.projectId,
        orgId,
        dto.status,
        task.requestedById,
        updated.assigneeId,
        actorId,
      );
    }

    if (dto.assigneeId && dto.assigneeId !== task.assigneeId) {
      this.notifications.notifyTaskAssigned(
        task.title,
        task.projectId,
        orgId,
        dto.assigneeId,
        { taskId: task.id, actorId },
      );
    }

    return updated;
  }

  /**
   * Cancel a task that the client originally requested.
   * Only the requesting user can cancel their own open tasks.
   */
  async cancelClientTask(taskId: string, userId: string, orgId: string) {
    const task = await this.prisma.task.findFirst({
      where: { id: taskId, organizationId: orgId, internal: false },
    });
    if (!task) throw new NotFoundException("Task not found");
    if (task.requestedById !== userId) throw new ForbiddenException("Cannot cancel this task");
    if (task.type !== "checkbox") throw new BadRequestException("Only checkbox tasks can be cancelled");
    if (task.status !== "open") throw new BadRequestException("Only open tasks can be cancelled");

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: { status: "cancelled" },
    });

    this.notifications.notifyTaskStatusChanged(
      task.id,
      task.title,
      task.projectId,
      orgId,
      "cancelled",
      task.requestedById,
      task.assigneeId,
      userId,
    );

    return updated;
  }

  async reorder(taskIds: string[], orgId: string) {
    const updates = taskIds.map((id, index) =>
      this.prisma.task.updateMany({
        where: { id, organizationId: orgId },
        data: { order: index },
      }),
    );
    await this.prisma.$transaction(updates);
  }

  async remove(id: string, orgId: string) {
    const task = await this.prisma.task.findFirst({
      where: { id, organizationId: orgId },
    });
    if (!task) throw new NotFoundException("Task not found");

    await this.prisma.task.delete({ where: { id } });
  }
}
