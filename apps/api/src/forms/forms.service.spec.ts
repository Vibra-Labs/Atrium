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
    /** Rows the FOR UPDATE lock finds: none once the form is deleted. */
    locked?: unknown[];
    deleteCount?: number;
    files?: unknown[];
    revisionCount?: number;
    revisions?: unknown[];
  } = {},
) {
  const prisma = {
    file: {
      findMany: mock((_a: unknown) => Promise.resolve(opts.files ?? [])),
      findFirst: mock((args: { where: { id: string; uploadedById: string; formUpload?: boolean } }) =>
        Promise.resolve(
          ((opts.files ?? []) as { id: string; uploadedById: string; formUpload?: boolean }[]).find(
            (f) =>
              f.id === args.where.id &&
              f.uploadedById === args.where.uploadedById &&
              (args.where.formUpload === undefined || f.formUpload === args.where.formUpload),
          ) ?? null,
        ),
      ),
    },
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
      findMany: mock((_a: unknown): Promise<unknown[]> => Promise.resolve([FORM])),
      findFirst: mock((_a: unknown) => Promise.resolve(opts.form === undefined ? FORM : opts.form)),
      updateMany: mock((_a: unknown) => Promise.resolve({ count: 1 })),
      deleteMany: mock((_a: unknown) => Promise.resolve({ count: opts.deleteCount ?? 1 })),
    },
  };
  const notifications = { notifyFormSubmitted: mock((..._a: unknown[]) => {}), notifyFormRequested: mock((_id: string) => {}) };
  const activity = { create: mock((_a: unknown) => Promise.resolve({})) };
  const files = { remove: mock((_id: string, _org: string) => Promise.resolve()) };
  const withTx = Object.assign(prisma, {
    $transaction: mock(<T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(prisma)),
    $queryRaw: mock((..._a: unknown[]) => Promise.resolve(opts.locked ?? [{ id: "form-1" }])),
  });
  const service: FormsService = new FormsService(withTx as never, notifications as never, activity as never, files as never);
  return { service, prisma: withTx, notifications, activity, files };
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
    expect(args.where).toEqual({ id: "form-1", organizationId: "org-1" });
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
    // Found when the client opens it, gone by the time it's locked to save.
    const { service, prisma } = build({ assignment: { id: "pc-1" }, locked: [] });
    await expect(service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1")).rejects.toThrow(
      "This form was deleted",
    );
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("locks the form while saving, so answers sent at the same moment are saved one at a time", async () => {
    const { service, prisma } = build({ assignment: { id: "pc-1" } });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    const [strings] = prisma.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray];
    expect(strings.join("?")).toContain("FOR UPDATE");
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
    // Unanswered when the client opened it; by the time the lock is held, the first click saved these.
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(FORM)
      .mockResolvedValueOnce({ answers: { f1: "Mojoh" }, submittedAt: new Date(), submittedById: "client-1" });
    await service.submit("form-1", { f1: "Mojoh" }, "client-1", "member", "org-1");
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
    expect(prisma.formAnswerRevision.create).not.toHaveBeenCalled();
    expect(notifications.notifyFormSubmitted).not.toHaveBeenCalled();
  });

  it("treats different answers from a second client, or a stale tab, as an edit the team is told about", async () => {
    // Unanswered when this client opened it; another client answered first.
    const { service, prisma, notifications, activity } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(FORM)
      .mockResolvedValueOnce({ answers: { f1: "Acme" }, submittedAt: new Date(), submittedById: "client-1" });
    await service.submit("form-1", { f1: "Globex" }, "client-2", "member", "org-1");
    const [args] = prisma.projectForm.updateMany.mock.calls[0] as unknown as [{ data: Record<string, unknown> }];
    expect(args.data).toEqual({ answers: { f1: "Globex" }, submittedById: "client-2" });
    expect(prisma.formAnswerRevision.create).toHaveBeenCalledTimes(1);
    expect(activity.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "form_edited", action: "changed_answers", detail: "Company name" }),
    );
    expect(notifications.notifyFormSubmitted).toHaveBeenCalledWith("proj-1", "org-1", "Kickoff questionnaire", "Greg Stenson", true);
  });

  it("refuses answers based on a version of the form that someone else has since answered", async () => {
    const opened: Date = new Date("2026-12-01T10:00:00.000Z");
    const { service, prisma, notifications } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.findFirst.mockResolvedValueOnce(FORM).mockResolvedValueOnce({
      answers: { f1: "Acme" },
      submittedAt: new Date("2026-12-01T10:05:00.000Z"),
      submittedById: "client-1",
      updatedAt: new Date("2026-12-01T10:05:00.000Z"),
    });
    await expect(
      service.submit("form-1", { f1: "Globex" }, "client-2", "member", "org-1", opened.toISOString()),
    ).rejects.toThrow("changed by someone else");
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
    expect(notifications.notifyFormSubmitted).not.toHaveBeenCalled();
  });

  it("saves answers based on the version of the form that is still current", async () => {
    const opened: Date = new Date("2026-12-01T10:00:00.000Z");
    const { service, prisma } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(FORM)
      .mockResolvedValueOnce({ answers: null, submittedAt: null, submittedById: null, updatedAt: opened });
    await service.submit("form-1", { f1: "Globex" }, "client-2", "member", "org-1", opened.toISOString());
    expect(prisma.projectForm.updateMany).toHaveBeenCalledTimes(1);
  });

  it("names what changed against the answers saved when the lock is held, not when the form was opened", async () => {
    const opened = { ...FORM, submittedAt: new Date("2026-12-01"), answers: { f1: "Mojoh" } };
    const { service, prisma, activity } = build({ assignment: { id: "pc-1" } });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(opened)
      .mockResolvedValueOnce({ answers: { f1: "Mojoh Co" }, submittedAt: new Date("2026-12-01"), submittedById: "c" });
    // Another edit already saved "Mojoh Co"; sending "Mojoh Co" again changes nothing.
    await service.submit("form-1", { f1: "Mojoh Co" }, "client-1", "member", "org-1");
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
    expect(activity.create).not.toHaveBeenCalled();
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
    await expect(service.submit("form-1", { f1: "made-up-file" }, "client-1", "member", "org-1")).rejects.toThrow(
      '"Logo" must be a file you uploaded',
    );
    const [args] = prisma.file.findMany.mock.calls[0] as unknown as [{ where: unknown }];
    expect(args.where).toEqual({ id: { in: ["made-up-file"] }, projectId: "proj-1", organizationId: "org-1" });
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("won't take another person's upload as a new file answer", async () => {
    const form = { ...FORM, fields: [{ id: "f1", label: "Logo", type: "file", required: true }] };
    const { service } = build({ form, assignment: { id: "pc-1" }, files: [{ id: "file-1", uploadedById: "someone-else" }] });
    await expect(service.submit("form-1", { f1: "file-1" }, "client-1", "member", "org-1")).rejects.toThrow(
      '"Logo" must be a file you uploaded',
    );
  });

  it("checks kept files against the answers saved when the lock is held, not when the form was opened", async () => {
    // Opened with another client's file in the answers; that client dropped it before this save.
    const fields = [{ id: "f1", label: "Logo", type: "file", required: true }];
    const opened = { ...FORM, fields, submittedAt: new Date("2026-12-01"), answers: { f1: "their-file" } };
    const { service, prisma } = build({
      assignment: { id: "pc-1" },
      files: [{ id: "their-file", uploadedById: "client-1" }],
    });
    prisma.projectForm.findFirst
      .mockResolvedValueOnce(opened)
      .mockResolvedValueOnce({ answers: { f1: "new-file" }, submittedAt: new Date("2026-12-01"), submittedById: "client-1" });
    await expect(service.submit("form-1", { f1: "their-file" }, "client-2", "member", "org-1")).rejects.toThrow(
      '"Logo" must be a file you uploaded',
    );
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("asks for a new upload when a file kept from the saved answers was deleted", async () => {
    const form = {
      ...FORM,
      fields: [
        { id: "f1", label: "Company name", type: "text", required: true },
        { id: "f2", label: "Logo", type: "file", required: true },
      ],
      submittedAt: new Date("2026-12-01"),
      answers: { f1: "Mojoh", f2: "deleted-file" },
    };
    const { service, prisma } = build({ form, assignment: { id: "pc-1" }, files: [] });
    await expect(
      service.submit("form-1", { f1: "Mojoh Co", f2: "deleted-file" }, "client-1", "member", "org-1"),
    ).rejects.toThrow('The file for "Logo" was removed. Upload it again');
    expect(prisma.projectForm.updateMany).not.toHaveBeenCalled();
  });

  it("accepts a file the client uploaded to this project", async () => {
    const form = { ...FORM, fields: [{ id: "f1", label: "Logo", type: "file", required: true }] };
    const { service } = build({ form, assignment: { id: "pc-1" }, files: [{ id: "file-1", uploadedById: "client-1" }] });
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
    const { service } = build({
      form,
      assignment: { id: "pc-1" },
      files: [{ id: "file-from-first-client", uploadedById: "client-1" }],
    });
    await expect(
      service.submit("form-1", { f1: "file-from-first-client" }, "client-2", "member", "org-1"),
    ).resolves.toEqual({ submitted: true });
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
      truncated: false,
    });
    // The newest 100, so a form edited thousands of times can't make this huge.
    const [args] = prisma.formAnswerRevision.findMany.mock.calls[0] as unknown as [
      { where: unknown; orderBy: unknown; take: number },
    ];
    expect(args.where).toEqual({ formId: "form-1", organizationId: "org-1" });
    expect(args.orderBy).toEqual({ createdAt: "desc" });
    // One more than shown, so the oldest edit shown still has the answers before it.
    expect(args.take).toBe(101);
  });

  it("says when older versions were left out", async () => {
    const rows = Array.from({ length: 101 }, (_: unknown, i: number) => ({
      id: `rev-${i}`,
      answers: { f1: `v${i}` },
      savedById: "client-1",
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    }));
    const { service } = build({ revisions: rows });
    const result: { revisions: unknown[]; truncated: boolean } = await service.revisions("form-1", "org-1");
    expect(result.revisions).toHaveLength(101);
    expect(result.truncated).toBe(true);
  });

  it("won't list revisions of a form in another workspace", async () => {
    const { service } = build({ form: null });
    await expect(service.revisions("form-x", "org-1")).rejects.toThrow("Form not found");
  });

  it("lets a client discard their own unused form upload, checked under the lock a submit takes", async () => {
    const { service, prisma, files } = build({
      assignment: { id: "pc-1" },
      files: [{ id: "file-1", uploadedById: "client-1", projectId: "proj-1", formUpload: true }],
    });
    prisma.projectForm.findMany = mock((_a: unknown) => Promise.resolve([]));
    await service.discardUpload("file-1", "client-1", "member", "org-1");
    expect(prisma.$transaction).toHaveBeenCalled();
    const sql: string = (prisma.$queryRaw.mock.calls[0][0] as string[]).join("?");
    expect(sql).toContain("FOR UPDATE");
    expect(files.remove).toHaveBeenCalledWith("file-1", "org-1");
  });

  it("won't discard a file the client uploaded from the Files tab", async () => {
    const { service, files } = build({
      assignment: { id: "pc-1" },
      files: [{ id: "file-1", uploadedById: "client-1", projectId: "proj-1", formUpload: false }],
    });
    await expect(service.discardUpload("file-1", "client-1", "member", "org-1")).rejects.toThrow("File not found");
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("won't discard an upload on a project the client was removed from", async () => {
    const { service, files } = build({
      assignment: null,
      files: [{ id: "file-1", uploadedById: "client-1", projectId: "proj-1", formUpload: true }],
    });
    await expect(service.discardUpload("file-1", "client-1", "member", "org-1")).rejects.toThrow(
      "You do not have access to this project",
    );
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("won't discard an upload on an archived project", async () => {
    const { service, files } = build({
      assignment: { id: "pc-1" },
      project: { id: "proj-1", archivedAt: new Date() },
      files: [{ id: "file-1", uploadedById: "client-1", projectId: "proj-1", formUpload: true }],
    });
    await expect(service.discardUpload("file-1", "client-1", "member", "org-1")).rejects.toThrow(
      "This project is archived",
    );
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("won't discard a file a form's saved answers use", async () => {
    const { service, prisma, files } = build({
      assignment: { id: "pc-1" },
      files: [{ id: "file-1", uploadedById: "client-1", projectId: "proj-1", formUpload: true }],
    });
    prisma.projectForm.findMany = mock((_a: unknown) =>
      Promise.resolve([{ fields: [{ id: "f1", label: "Logo", type: "file", required: true }], answers: { f1: "file-1" } }]),
    );
    await expect(service.discardUpload("file-1", "client-1", "member", "org-1")).rejects.toThrow(
      "This file is an answer to a form",
    );
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("won't discard someone else's file", async () => {
    const { service, files } = build({
      assignment: { id: "pc-1" },
      files: [{ id: "file-1", uploadedById: "someone-else", projectId: "proj-1", formUpload: true }],
    });
    await expect(service.discardUpload("file-1", "client-1", "member", "org-1")).rejects.toThrow("File not found");
    expect(files.remove).not.toHaveBeenCalled();
  });

  it("deletes only within the workspace", async () => {
    const { service, prisma } = build({ deleteCount: 0 });
    await expect(service.remove("form-1", "org-1")).rejects.toThrow("Form not found");
    expect(prisma.projectForm.deleteMany).toHaveBeenCalledWith({ where: { id: "form-1", organizationId: "org-1" } });
  });
});
