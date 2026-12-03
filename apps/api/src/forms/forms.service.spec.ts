import { describe, expect, it, mock } from "bun:test";
import { FormsService } from "./forms.service";
import type { CreateFormDto } from "./forms.dto";

const FORM = {
  id: "form-1",
  title: "Kickoff questionnaire",
  projectId: "proj-1",
  organizationId: "org-1",
  submittedAt: null,
  fields: [{ id: "f1", label: "Company name", type: "text", required: true }],
};

function build(opts: { project?: unknown; form?: unknown; assignment?: unknown; claimCount?: number; deleteCount?: number } = {}) {
  const prisma = {
    project: { findFirst: mock((_a: unknown) => Promise.resolve(opts.project === undefined ? { id: "proj-1" } : opts.project)) },
    projectClient: { findFirst: mock((_a: unknown) => Promise.resolve(opts.assignment ?? null)) },
    user: { findUnique: mock((_a: unknown) => Promise.resolve({ name: "Greg Stenson" })) },
    projectForm: {
      create: mock((args: { data: Record<string, unknown> }) => Promise.resolve({ id: "form-1", ...args.data })),
      findMany: mock((_a: unknown) => Promise.resolve([FORM])),
      findFirst: mock((_a: unknown) => Promise.resolve(opts.form === undefined ? FORM : opts.form)),
      updateMany: mock((_a: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
      deleteMany: mock((_a: unknown) => Promise.resolve({ count: opts.deleteCount ?? 1 })),
    },
  };
  const notifications = { notifyFormSubmitted: mock((..._a: unknown[]) => {}), notifyFormRequested: mock((_id: string) => {}) };
  const service: FormsService = new FormsService(prisma as never, notifications as never);
  return { service, prisma, notifications };
}

const DTO: CreateFormDto = {
  projectId: "proj-1",
  title: "Kickoff questionnaire",
  fields: [
    { label: "Company name", type: "text", required: true },
    { label: "Budget", type: "select", required: false, options: ["Small", "Large"] },
  ],
};

describe("FormsService", () => {
  it("creates a form on a project in the workspace, numbering its questions", async () => {
    const { service, prisma } = build();
    await service.create(DTO, "org-1", "user-1");
    expect(prisma.projectForm.create).toHaveBeenCalledWith({
      data: {
        title: "Kickoff questionnaire",
        description: null,
        projectId: "proj-1",
        organizationId: "org-1",
        createdById: "user-1",
        fields: [
          { id: "f1", label: "Company name", type: "text", required: true },
          { id: "f2", label: "Budget", type: "select", required: false, options: ["Small", "Large"] },
        ],
      },
    });
  });

  it("tells the project's clients a form is waiting", async () => {
    const { service, notifications } = build();
    await service.create(DTO, "org-1", "user-1");
    expect(notifications.notifyFormRequested).toHaveBeenCalledWith("form-1");
  });

  it("refuses a project from another workspace", async () => {
    const { service } = build({ project: null });
    await expect(service.create(DTO, "org-1", "user-1")).rejects.toThrow("Project not found");
  });

  it("refuses a choice question with no options", async () => {
    const { service } = build();
    const dto: CreateFormDto = { ...DTO, fields: [{ label: "Budget", type: "select", required: true }] };
    await expect(service.create(dto, "org-1", "user-1")).rejects.toThrow('"Budget" needs at least one option');
  });

  it("refuses a question that is only spaces", async () => {
    const { service } = build();
    const dto: CreateFormDto = { ...DTO, fields: [{ label: "   ", type: "text", required: true }] };
    await expect(service.create(dto, "org-1", "user-1")).rejects.toThrow("Every question needs a label");
  });

  it("drops blank and repeated options", async () => {
    const { service, prisma } = build();
    const dto: CreateFormDto = {
      ...DTO,
      fields: [{ label: "Budget", type: "select", required: true, options: [" Small ", "", "Small", "Large", "  "] }],
    };
    await service.create(dto, "org-1", "user-1");
    const [args] = prisma.projectForm.create.mock.calls[0] as unknown as [{ data: { fields: { options?: string[] }[] } }];
    expect(args.data.fields[0].options).toEqual(["Small", "Large"]);
  });

  it("refuses a choice question whose options are all blank", async () => {
    const { service } = build();
    const dto: CreateFormDto = { ...DTO, fields: [{ label: "Budget", type: "select", required: true, options: [" ", ""] }] };
    await expect(service.create(dto, "org-1", "user-1")).rejects.toThrow('"Budget" needs at least one option');
  });

  it("only lets clients answer, so the team can't lock a form by mistake", async () => {
    const { service, prisma } = build();
    await expect(service.submit("form-1", { f1: "Mojoh" }, "owner-1", "owner", "org-1")).rejects.toThrow(
      "Only clients can answer forms",
    );
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("only shows a client the forms on projects they're on", async () => {
    const { service } = build({ assignment: null });
    await expect(service.findMine("proj-1", "client-1", "member", "org-1")).rejects.toThrow("You do not have access");
  });

  it("lists a project's forms for a client who is on it", async () => {
    const { service } = build({ assignment: { id: "pc-1" } });
    const forms: unknown[] = await service.findMine("proj-1", "client-1", "member", "org-1");
    expect(forms).toEqual([FORM]);
  });

  it("records a valid submission once and tells the team", async () => {
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: " Mojoh " }, "client-1", "member", "org-1");
    const [args] = prisma.projectForm.updateMany.mock.calls[0] as unknown as [{ where: unknown; data: Record<string, unknown> }];
    expect(args.where).toEqual({ id: "form-1", organizationId: "org-1", submittedAt: null });
    expect(args.data.answers).toEqual({ f1: "Mojoh" });
    expect(args.data.submittedById).toBe("client-1");
    expect(args.data.submittedAt).toBeInstanceOf(Date);
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith("proj-1", "org-1", "Kickoff questionnaire", "Greg Stenson");
  });

  it("refuses a form on an archived project, so its clients aren't emailed", async () => {
    const { service, notifications } = build({ project: { id: "proj-1", archivedAt: new Date(), pursuit: null } });
    await expect(service.create(DTO, "org-1", "user-1")).rejects.toThrow("This project is archived");
    expect(notifications.notifyFormRequested).not.toHaveBeenCalled();
  });

  it("refuses a form on a potential contract", async () => {
    const { service } = build({ project: { id: "proj-1", archivedAt: null, pursuit: { outcome: "open" } } });
    await expect(service.create(DTO, "org-1", "user-1")).rejects.toThrow(
      "This is a potential contract. Mark it won before sending forms",
    );
  });

  it("says a form was deleted, not answered, when it goes while the client is sending", async () => {
    // Found when the client opens it, gone by the time the lost claim is checked.
    const { service, prisma } = build({ form: null, assignment: { id: "pc-1" }, claimCount: 0 });
    prisma.projectForm.findFirst.mockResolvedValueOnce(FORM);
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).rejects.toThrow(
      "This form was deleted",
    );
  });

  it("still counts the answers when the client's name can't be looked up", async () => {
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    prisma.user.findUnique = mock((_a: unknown) => Promise.reject(new Error("db blip")));
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).resolves.toEqual({
      submitted: true,
    });
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith("proj-1", "org-1", "Kickoff questionnaire", "A client");
  });

  it("refuses a second submission", async () => {
    const { service, notifications } = build({ assignment: { id: "pc-1" }, claimCount: 0 });
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).rejects.toThrow(
      "This form has already been submitted",
    );
    expect(notifications.notifyFormSubmitted).not.toHaveBeenCalled();
  });

  it("refuses answers that don't fit the form", async () => {
    const { service } = build({ assignment: { id: "pc-1" } });
    await expect(service.submit("form-1", {}, "client-1", "member", "org-1")).rejects.toThrow('"Company name" is required');
  });

  it("refuses a form from another workspace", async () => {
    const { service } = build({ form: null });
    await expect(service.submit("form-x", { f1: "A" }, "client-1", "member", "org-1")).rejects.toThrow("Form not found");
  });

  it("deletes only within the workspace", async () => {
    const { service, prisma } = build({ deleteCount: 0 });
    await expect(service.remove("form-1", "org-1")).rejects.toThrow("Form not found");
    expect(prisma.projectForm.deleteMany).toHaveBeenCalledWith({ where: { id: "form-1", organizationId: "org-1" } });
  });
});
