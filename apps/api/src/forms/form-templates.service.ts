import { Injectable, NotFoundException } from "@nestjs/common";
import type { FormTemplate, Prisma } from "@atrium/database";
import { PrismaService } from "../prisma/prisma.service";
import { formTitle, normalizeFields } from "./form-answers";
import type { FormContentDto } from "./forms.dto";

interface TemplateContent {
  title: string;
  description: string | null;
  fields: Prisma.InputJsonValue;
}

function templateContent(dto: FormContentDto): TemplateContent {
  return {
    title: formTitle(dto.title),
    description: dto.description?.trim() || null,
    fields: normalizeFields(dto.fields) as unknown as Prisma.InputJsonValue,
  };
}

/** Workspace questionnaires the team reuses on projects. */
@Injectable()
export class FormTemplatesService {
  constructor(private prisma: PrismaService) {}

  list(orgId: string): Promise<FormTemplate[]> {
    return this.prisma.formTemplate.findMany({ where: { organizationId: orgId }, orderBy: { updatedAt: "desc" } });
  }

  async create(dto: FormContentDto, orgId: string, userId: string): Promise<FormTemplate> {
    return this.prisma.formTemplate.create({
      data: { ...templateContent(dto), organizationId: orgId, createdById: userId },
    });
  }

  /** Replaces the template's content. Forms already sent from it keep their own copy. */
  async update(id: string, dto: FormContentDto, orgId: string): Promise<FormTemplate> {
    const { count }: { count: number } = await this.prisma.formTemplate.updateMany({
      where: { id, organizationId: orgId },
      data: templateContent(dto),
    });
    if (count === 0) throw new NotFoundException("Template not found");
    const template: FormTemplate | null = await this.prisma.formTemplate.findFirst({ where: { id, organizationId: orgId } });
    if (!template) throw new NotFoundException("Template not found");
    return template;
  }

  async remove(id: string, orgId: string): Promise<void> {
    const { count }: { count: number } = await this.prisma.formTemplate.deleteMany({ where: { id, organizationId: orgId } });
    if (count === 0) throw new NotFoundException("Template not found");
  }
}
