import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma, ProjectForm } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { NotificationsService } from "../notifications/notifications.service";
import { assertProjectAccess } from "../common/helpers/assert-project-access";
import { validateAnswers, type FormField } from "./form-answers";
import type { CreateFormDto, FormFieldDto } from "./forms.dto";

@Injectable()
export class FormsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  async create(dto: CreateFormDto, orgId: string, userId: string): Promise<ProjectForm> {
    const project: { id: string } | null = await this.prisma.project.findFirst({
      where: { id: dto.projectId, organizationId: orgId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException("Project not found");

    const fields: FormField[] = dto.fields.map((f: FormFieldDto, i: number) => {
      const label: string = f.label.trim();
      if (!label) throw new BadRequestException("Every question needs a label");
      const field: FormField = { id: `f${i + 1}`, label, type: f.type, required: f.required };
      if (f.type === "select") {
        // Blank and repeated options would show as empty or ambiguous choices.
        const options: string[] = [...new Set((f.options ?? []).map((o: string) => o.trim()).filter(Boolean))];
        if (options.length === 0) throw new BadRequestException(`"${label}" needs at least one option`);
        field.options = options;
      }
      return field;
    });

    const form: ProjectForm = await this.prisma.projectForm.create({
      data: {
        title: dto.title.trim(),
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
    const { count } = await this.prisma.projectForm.updateMany({
      where: { id: formId, organizationId: orgId, submittedAt: null },
      data: { answers: cleaned, submittedAt: new Date(), submittedById: userId },
    });
    if (count === 0) throw new ConflictException("This form has already been submitted");

    const user: { name: string } | null = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    this.notifications.notifyFormSubmitted(form.projectId, orgId, form.title, user?.name ?? "A client");
    return { submitted: true };
  }

  async remove(id: string, orgId: string): Promise<void> {
    const { count } = await this.prisma.projectForm.deleteMany({ where: { id, organizationId: orgId } });
    if (count === 0) throw new NotFoundException("Form not found");
  }
}
