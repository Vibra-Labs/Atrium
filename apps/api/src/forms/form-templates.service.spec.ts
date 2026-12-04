import { describe, expect, it, mock, type Mock } from "bun:test";
import { NotFoundException } from "@nestjs/common";
import { FormTemplatesService } from "./form-templates.service";
import type { FormContentDto } from "./forms.dto";

const TEMPLATE = { id: "tpl-1", title: "Kickoff", description: null, fields: [], organizationId: "org-1" };

type QueryMock = Mock<(args: unknown) => Promise<unknown>>;

interface Built {
  service: FormTemplatesService;
  prisma: { formTemplate: Record<"findMany" | "findFirst" | "create" | "updateMany" | "deleteMany", QueryMock> };
}

function build(opts: { count?: number } = {}): Built {
  const prisma: Built["prisma"] = {
    formTemplate: {
      findMany: mock((_a: unknown) => Promise.resolve([TEMPLATE])),
      findFirst: mock((_a: unknown) => Promise.resolve(TEMPLATE)),
      create: mock((args: unknown) => Promise.resolve({ id: "tpl-1", ...(args as { data: Record<string, unknown> }).data })),
      updateMany: mock((_a: unknown) => Promise.resolve({ count: opts.count ?? 1 })),
      deleteMany: mock((_a: unknown) => Promise.resolve({ count: opts.count ?? 1 })),
    },
  };
  const service: FormTemplatesService = new FormTemplatesService(prisma as never);
  return { service, prisma };
}

const DTO: FormContentDto = {
  title: "  Kickoff questionnaire ",
  description: "  ",
  fields: [{ label: " Budget ", type: "select", required: true, options: ["Small", " Small", "Large"] }],
};

describe("FormTemplatesService", () => {
  it("lists only this workspace's templates, newest change first", async () => {
    const { service, prisma } = build();
    await service.list("org-1");
    expect(prisma.formTemplate.findMany).toHaveBeenCalledWith({
      where: { organizationId: "org-1" },
      orderBy: { updatedAt: "desc" },
    });
  });

  it("saves a trimmed title, no blank description, and checked questions", async () => {
    const { service, prisma } = build();
    await service.create(DTO, "org-1", "user-1");
    expect(prisma.formTemplate.create).toHaveBeenCalledWith({
      data: {
        title: "Kickoff questionnaire",
        description: null,
        fields: [{ id: "f1", label: "Budget", type: "select", required: true, options: ["Small", "Large"] }],
        organizationId: "org-1",
        createdById: "user-1",
      },
    });
  });

  it("refuses a choice question with no options", async () => {
    const { service } = build();
    const dto: FormContentDto = { title: "T", fields: [{ label: "Size", type: "select", required: false, options: [" "] }] };
    await expect(service.create(dto, "org-1", "user-1")).rejects.toThrow('"Size" needs at least one option');
  });

  it("replaces a template's content within the workspace", async () => {
    const { service, prisma } = build();
    await service.update("tpl-1", DTO, "org-1");
    expect(prisma.formTemplate.updateMany).toHaveBeenCalledWith({
      where: { id: "tpl-1", organizationId: "org-1" },
      data: {
        title: "Kickoff questionnaire",
        description: null,
        fields: [{ id: "f1", label: "Budget", type: "select", required: true, options: ["Small", "Large"] }],
      },
    });
  });

  it("can't change or delete another workspace's template", async () => {
    const { service } = build({ count: 0 });
    await expect(service.update("tpl-1", DTO, "org-2")).rejects.toThrow(NotFoundException);
    await expect(service.remove("tpl-1", "org-2")).rejects.toThrow(NotFoundException);
  });

  it("deletes a template within the workspace", async () => {
    const { service, prisma } = build();
    await service.remove("tpl-1", "org-1");
    expect(prisma.formTemplate.deleteMany).toHaveBeenCalledWith({ where: { id: "tpl-1", organizationId: "org-1" } });
  });
});
