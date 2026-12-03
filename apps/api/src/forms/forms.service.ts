import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import type { Prisma, ProjectForm } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { assertProjectAccess } from "../common/helpers/assert-project-access";
import { formTitle, normalizeFields, validateAnswers, type FormField } from "./form-answers";
import type { CreateFormDto } from "./forms.dto";

@Injectable()
export class FormsService {
  private readonly logger: Logger = new Logger(FormsService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  async create(dto: CreateFormDto, orgId: string, userId: string): Promise<ProjectForm> {
    const project: { archivedAt: Date | null; pursuit: { outcome: string } | null } | null =
      await this.prisma.project.findFirst({
        where: { id: dto.projectId, organizationId: orgId },
        select: { archivedAt: true, pursuit: { select: { outcome: true } } },
      });
    if (!project) throw new NotFoundException("Project not found");
    // Either way the form would email clients about a project they can't act on.
    if (project.archivedAt) throw new BadRequestException("This project is archived");
    if (project.pursuit && project.pursuit.outcome !== "won") {
      throw new BadRequestException("This is a potential contract. Mark it won before sending forms");
    }

    const fields: FormField[] = normalizeFields(dto.fields);

    const form: ProjectForm = await this.prisma.projectForm.create({
      data: {
        title: formTitle(dto.title),
        description: dto.description?.trim() || null,
        projectId: dto.projectId,
        organizationId: orgId,
        createdById: userId,
        fields: fields as unknown as Prisma.InputJsonValue,
      },
    });
    this.notifications.notifyFormRequested(form.id);
    return form;
  }

  /** The team's view of a project's forms, answers included. */
  findForProject(projectId: string, orgId: string): Promise<ProjectForm[]> {
    return this.prisma.projectForm.findMany({
      where: { projectId, organizationId: orgId },
      orderBy: { createdAt: "desc" },
    });
  }

  /** A client's view: only projects they're on. */
  async findMine(projectId: string, userId: string, role: string, orgId: string): Promise<ProjectForm[]> {
    await assertProjectAccess(this.prisma, projectId, userId, role, orgId);
    return this.findForProject(projectId, orgId);
  }

  async submit(
    formId: string,
    answers: Record<string, unknown>,
    userId: string,
    role: string,
    orgId: string,
  ): Promise<{ submitted: true }> {
    const form: ProjectForm | null = await this.prisma.projectForm.findFirst({
      where: { id: formId, organizationId: orgId },
    });
    if (!form) throw new NotFoundException("Form not found");
    // The team can see a client's form in the portal preview; answering it would lock it.
    if (role !== "member") throw new ForbiddenException("Only clients can answer forms");
    await assertProjectAccess(this.prisma, form.projectId, userId, role, orgId);

    const cleaned: Record<string, string> = validateAnswers(form.fields as unknown as FormField[], answers);
    // Claim on submittedAt so a double click or a second tab can't overwrite the first answers.
    const { count }: { count: number } = await this.prisma.projectForm.updateMany({
      where: { id: formId, organizationId: orgId, submittedAt: null },
      data: { answers: cleaned, submittedAt: new Date(), submittedById: userId },
    });
    if (count === 0) {
      // Lost the claim: either it was answered first, or the team deleted it meanwhile.
      const stillThere: { id: string } | null = await this.prisma.projectForm.findFirst({
        where: { id: formId, organizationId: orgId },
        select: { id: true },
      });
      if (!stillThere) throw new NotFoundException("This form was deleted");
      throw new ConflictException("This form has already been submitted");
    }

    // The answers are saved; a failed name lookup mustn't make the client think they weren't.
    const clientName: string = await this.prisma.user
      .findUnique({ where: { id: userId }, select: { name: true } })
      .then((user: { name: string } | null) => user?.name ?? "A client")
      .catch((err: unknown) => {
        this.logger.error(`Failed to look up the client who answered form ${formId}`, err);
        return "A client";
      });
    this.notifications.notifyFormSubmitted(form.projectId, orgId, form.title, clientName);
    return { submitted: true };
  }

  async remove(id: string, orgId: string): Promise<void> {
    const { count }: { count: number } = await this.prisma.projectForm.deleteMany({ where: { id, organizationId: orgId } });
    if (count === 0) throw new NotFoundException("Form not found");
  }
}
