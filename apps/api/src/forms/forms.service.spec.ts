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

function build(
  opts: {
    project?: unknown;
    form?: unknown;
    assignment?: unknown;
    claimCount?: number;
    deleteCount?: number;
    files?: unknown[];
    revisionCount?: number;
    revisions?: unknown[];
  } = {},
) {
  const prisma = {
    file: { findMany: mock((_a: unknown) => Promise.resolve(opts.files ?? [])) },
    project: { findFirst: mock((_a: unknown) => Promise.resolve(opts.project === undefined ? { id: "proj-1" } : opts.project)) },
    projectClient: { findFirst: mock((_a: unknown) => Promise.resolve(opts.assignment ?? null)) },
    user: {
      findUnique: mock((_a: unknown) => Promise.resolve({ name: "Greg Stenson" })),
      findMany: mock((_a: unknown) => Promise.resolve([{ id: "client-1", name: "Greg Stenson" }])),
    },
    formAnswerRevision: {
      create: mock((_a: unknown) => Promise.resolve({})),
      count: mock((_a: unknown) => Promise.resolve(opts.revisionCount ?? 1)),
      findMany: mock((_a: unknown) => Promise.resolve(opts.revisions ?? [])),
    },
    projectForm: {
      create: mock((args: { data: Record<string, unknown> }) => Promise.resolve({ id: "form-1", ...args.data })),
      findMany: mock((_a: unknown) => Promise.resolve([FORM])),
      findFirst: mock((_a: unknown) => Promise.resolve(opts.form === undefined ? FORM : opts.form)),
      updateMany: mock((_a: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
      deleteMany: mock((_a: unknown) => Promise.resolve({ count: opts.deleteCount ?? 1 })),
    },
  };
  const notifications = { notifyFormSubmitted: mock((..._a: unknown[]) => {}), notifyFormRequested: mock((_id: string) => {}) };
  const activity = { create: mock((_a: unknown) => Promise.resolve({})) };
  const withTx = Object.assign(prisma, {
    $transaction: mock(<T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma)),
  });
  const service: FormsService = new FormsService(withTx as never, notifications as never, activity as never);
  return { service, prisma: withTx, notifications, activity };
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
    expect(forms).toEqual([{ ...FORM, files: [], revisionCount: 0 }]);
  });

  it("records a valid submission once and tells the team", async () => {
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: " Mojoh " }, "client-1", "member", "org-1");
    const [args] = prisma.projectForm.updateMany.mock.calls[0] as unknown as [{ where: unknown; data: Record<string, unknown> }];
    expect(args.where).toEqual({ id: "form-1", organizationId: "org-1", submittedAt: null });
    expect(args.data.answers).toEqual({ f1: "Mojoh" });
    expect(args.data.submittedById).toBe("client-1");
    expect(args.data.submittedAt).toBeInstanceOf(Date);
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith("proj-1", "org-1", "Kickoff questionnaire", "Greg Stenson", false);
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
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith("proj-1", "org-1", "Kickoff questionnaire", "A client", false);
  });

  it("lets a client change answers they already sent, and tells the team", async () => {
    const answered = { ...FORM, submittedAt: new Date("2026-12-01"), answers: { f1: "Mojoh" } };
    const { service, prisma, notifications } = build({ form: answered, assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: "Mojoh Coffee" }, "client-1", "member", "org-1");
    const [args] = prisma.projectForm.updateMany.mock.calls[0] as unknown as [{ where: unknown; data: Record<string, unknown> }];
    expect(args.where).toEqual({ id: "form-1", organizationId: "org-1" });
    expect(args.data).toEqual({ answers: { f1: "Mojoh Coffee" }, submittedById: "client-1" });
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith(
      "proj-1",
      "org-1",
      "Kickoff questionnaire",
      "Greg Stenson",
      true,
    );
  });

  it("won't take first answers on an archived project either", async () => {
    const { service, prisma, notifications } = build({
      assignment: { id: "pc-1" },
      project: { id: "proj-1", archivedAt: new Date() },
    });
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).rejects.toThrow(
      "This project is archived",
    );
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
    expect(notifications.notifyFormSubmitted).not.toHaveBeenCalled();
  });

  it("won't change answers on an archived project", async () => {
    const answered = { ...FORM, submittedAt: new Date("2026-12-01"), answers: { f1: "Mojoh" } };
    const { service, prisma } = build({
      form: answered,
      assignment: { id: "pc-1" },
      project: { id: "proj-1", archivedAt: new Date() },
    });
    await expect(service.submit("form-1", { f1: "New" }, "client-1", "member", "org-1")).rejects.toThrow(
      "This project is archived",
    );
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("saves nothing more when a double click sends the same answers twice", async () => {
    const { service, prisma } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.updateMany.mockResolvedValueOnce({ count: 0 });
    // The first send already stored these answers.
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(FORM)
      .mockResolvedValueOnce({ answers: { f1: "Mojoh" } });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    expect(prisma.projectForm.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.formAnswerRevision.create).not.toHaveBeenCalled();
  });

  it("keeps the later answers when two sends race, telling the team only once", async () => {
    // The first send claimed it a moment ago (a double click): this one just saves over it.
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(FORM)
      .mockResolvedValueOnce({ answers: { f1: "From the other tab" } });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    expect(prisma.projectForm.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.formAnswerRevision.create).toHaveBeenCalledTimes(1);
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

  it("only takes files the client uploaded to this project as file answers", async () => {
    const form = { ...FORM, fields: [{ id: "f1", label: "Logo", type: "file", required: true }] };
    const { service, prisma } = build({ form, assignment: { id: "pc-1" }, files: [] });
    await expect(service.submit("form-1", { f1: "someone-elses-file" }, "client-1", "member", "org-1")).rejects.toThrow(
      '"Logo" must be a file you uploaded',
    );
    const [args] = prisma.file.findMany.mock.calls[0] as unknown as [{ where: unknown }];
    expect(args.where).toEqual({
      id: { in: ["someone-elses-file"] },
      projectId: "proj-1",
      organizationId: "org-1",
      uploadedById: "client-1",
    });
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("accepts a file the client uploaded to this project", async () => {
    const form = { ...FORM, fields: [{ id: "f1", label: "Logo", type: "file", required: true }] };
    const { service } = build({ form, assignment: { id: "pc-1" }, files: [{ id: "file-1" }] });
    await expect(service.submit("form-1", { f1: "file-1" }, "client-1", "member", "org-1")).resolves.toEqual({
      submitted: true,
    });
  });

  it("keeps a file already in the answers when another client on the project edits them", async () => {
    const form = {
      ...FORM,
      fields: [{ id: "f1", label: "Logo", type: "file", required: true }],
      submittedAt: new Date("2026-12-01"),
      answers: { f1: "file-from-first-client" },
    };
    const { service, prisma } = build({ form, assignment: { id: "pc-1" }, files: [] });
    await expect(
      service.submit("form-1", { f1: "file-from-first-client" }, "client-2", "member", "org-1"),
    ).resolves.toEqual({ submitted: true });
    expect(prisma.file.findMany).not.toHaveBeenCalled();
  });

  it("names the files behind file answers, so they can be downloaded", async () => {
    const answered = {
      ...FORM,
      fields: [{ id: "f1", label: "Logo", type: "file", required: true }],
      answers: { f1: "file-1" },
    };
    const { service, prisma } = build({ files: [{ id: "file-1", filename: "logo.png" }] });
    prisma.projectForm.findMany = mock((_a: unknown) => Promise.resolve([answered]));
    const forms: { files: unknown }[] = await service.findForProject("proj-1", "org-1");
    expect(forms[0].files).toEqual([{ id: "file-1", filename: "logo.png" }]);
  });

  it("says how many versions of the answers were saved, so an edit shows without guessing from times", async () => {
    const { service, prisma } = build();
    prisma.projectForm.findMany = mock((_a: unknown) => Promise.resolve([{ ...FORM, _count: { revisions: 2 } }]));
    const forms: { revisionCount: number; _count?: unknown }[] = await service.findForProject("proj-1", "org-1");
    expect(forms[0].revisionCount).toBe(2);
    expect(forms[0]._count).toBeUndefined();
  });

  it("keeps every set of answers as a revision, saved with the answers", async () => {
    const { service, prisma } = build({ assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.formAnswerRevision.create).toHaveBeenCalledWith({
      data: { formId: "form-1", organizationId: "org-1", answers: { f1: "Mojoh" }, savedById: "client-1" },
    });
  });

  it("puts the first answers on the project timeline", async () => {
    const { service, activity } = build({ assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    expect(activity.create).toHaveBeenCalledWith({
      type: "form_answered",
      action: "answered",
      actorId: "client-1",
      targetId: "form-1",
      targetTitle: "Kickoff questionnaire",
      projectId: "proj-1",
      organizationId: "org-1",
    });
  });

  it("puts an edit on the timeline, naming the questions that changed", async () => {
    const answered = { ...FORM, submittedAt: new Date("2026-12-01"), submittedById: "client-1", answers: { f1: "Mojoh" } };
    const { service, activity } = build({ form: answered, assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: "Mojoh Coffee" }, "client-1", "member", "org-1");
    expect(activity.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "form_edited", action: "changed_answers", detail: "Company name" }),
    );
  });

  it("does nothing when the answers didn't change", async () => {
    const answered = { ...FORM, submittedAt: new Date("2026-12-01"), submittedById: "client-1", answers: { f1: "Mojoh" } };
    const { service, prisma, notifications, activity } = build({ form: answered, assignment: { id: "pc-1" } });
    await expect(service.submit("form-1", { f1: " Mojoh " }, "client-1", "member", "org-1")).resolves.toEqual({
      submitted: true,
    });
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
    expect(prisma.formAnswerRevision.create).not.toHaveBeenCalled();
    expect(notifications.notifyFormSubmitted).not.toHaveBeenCalled();
    expect(activity.create).not.toHaveBeenCalled();
  });

  it("keeps the original answers when a form answered before history existed is edited", async () => {
    const sentAt = new Date("2026-12-01T10:00:00Z");
    const answered = { ...FORM, submittedAt: sentAt, submittedById: "client-1", answers: { f1: "Mojoh" } };
    const { service, prisma } = build({ form: answered, assignment: { id: "pc-1" }, revisionCount: 0 });
    await service.submit("form-1", { f1: "Mojoh Coffee" }, "client-2", "member", "org-1");
    const calls = prisma.formAnswerRevision.create.mock.calls as unknown as [{ data: Record<string, unknown> }][];
    expect(calls.map(([a]) => a.data)).toEqual([
      { formId: "form-1", organizationId: "org-1", answers: { f1: "Mojoh" }, savedById: "client-1", createdAt: sentAt },
      { formId: "form-1", organizationId: "org-1", answers: { f1: "Mojoh Coffee" }, savedById: "client-2" },
    ]);
  });

  it("still saves the answers when the timeline entry can't be written", async () => {
    const { service, activity } = build({ assignment: { id: "pc-1" } });
    activity.create = mock((_a: unknown) => Promise.reject(new Error("db blip")));
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).resolves.toEqual({
      submitted: true,
    });
  });

  it("lists a form's revisions oldest first, with who saved each and the files they name", async () => {
    const form = { ...FORM, fields: [{ id: "f1", label: "Logo", type: "file", required: true }] };
    const savedAt = new Date("2026-12-01T10:00:00Z");
    const { service, prisma } = build({
      form,
      revisions: [{ id: "rev-1", answers: { f1: "file-1" }, savedById: "client-1", createdAt: savedAt }],
      files: [{ id: "file-1", filename: "logo.png" }],
    });
    await expect(service.revisions("form-1", "org-1")).resolves.toEqual({
      revisions: [{ id: "rev-1", answers: { f1: "file-1" }, savedAt, savedBy: { id: "client-1", name: "Greg Stenson" } }],
      files: [{ id: "file-1", filename: "logo.png" }],
    });
    // The newest 100, so a form edited thousands of times can't make this huge.
    const [args] = prisma.formAnswerRevision.findMany.mock.calls[0] as unknown as [
      { where: unknown; orderBy: unknown; take: number },
    ];
    expect(args.where).toEqual({ formId: "form-1", organizationId: "org-1" });
    expect(args.orderBy).toEqual({ createdAt: "desc" });
    expect(args.take).toBe(100);
  });

  it("won't list revisions of a form in another workspace", async () => {
    const { service } = build({ form: null });
    await expect(service.revisions("form-x", "org-1")).rejects.toThrow("Form not found");
  });

  it("deletes only within the workspace", async () => {
    const { service, prisma } = build({ deleteCount: 0 });
    await expect(service.remove("form-1", "org-1")).rejects.toThrow("Form not found");
    expect(prisma.projectForm.deleteMany).toHaveBeenCalledWith({ where: { id: "form-1", organizationId: "org-1" } });
  });
});
