import { describe, expect, it, mock } from "bun:test";
import { SAMPLE_INVOICE_NUMBER, SampleProjectService, buildSampleProject } from "./sample-project";

const NOW = new Date("2026-12-01T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

describe("buildSampleProject", () => {
  const plan = buildSampleProject(NOW);

  it("is marked as a sample, with a name a real client could see", () => {
    expect(plan.project.isSample).toBe(true);
    expect(plan.project.name).not.toContain("Sample");
  });

  it("has tasks in more than one state, including a decision for the client", () => {
    const statuses = new Set(plan.tasks.map((t) => t.status));
    expect(plan.tasks.length).toBeGreaterThanOrEqual(3);
    expect(statuses.has("done")).toBe(true);
    expect(statuses.has("open")).toBe(true);
    expect(plan.tasks.some((t) => t.type === "decision" && t.options.length >= 2)).toBe(true);
  });

  it("dates everything relative to now", () => {
    expect(plan.project.startDate.getTime()).toBe(NOW.getTime() - 7 * DAY);
    expect(plan.project.endDate.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("has an update, a link file and a draft invoice with line items", () => {
    expect(plan.update.content.length).toBeGreaterThan(20);
    expect(plan.file.type).toBe("LINK");
    expect(plan.file.url).toMatch(/^https:\/\//);
    expect(plan.invoice.status).toBe("draft");
    expect(plan.invoice.lineItems.length).toBeGreaterThan(0);
  });

  it("numbers the invoice below the first real one", () => {
    // Real invoices take the last number + 1, so INV-0000 leaves INV-0001 for the first real one.
    expect(plan.invoice.invoiceNumber).toBe(SAMPLE_INVOICE_NUMBER);
    expect(SAMPLE_INVOICE_NUMBER).toBe("INV-0000");
  });
});

describe("SampleProjectService.seed", () => {
  function makePrisma() {
    const tx = {
      project: { create: mock(() => Promise.resolve({ id: "proj-1" })) },
      task: { create: mock(() => Promise.resolve({ id: "task-1" })) },
      file: { create: mock(() => Promise.resolve({ id: "file-1" })) },
      projectUpdate: { create: mock(() => Promise.resolve({ id: "upd-1" })) },
      invoice: { create: mock(() => Promise.resolve({ id: "inv-1" })) },
      systemSettings: { findUnique: mock(() => Promise.resolve(null)) },
    };
    const prisma = {
      project: { findFirst: mock(() => Promise.resolve(null)) },
      $transaction: mock((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    };
    return { prisma, tx };
  }

  it("writes the project and its content into the workspace, authored by the owner", async () => {
    const { prisma, tx } = makePrisma();
    const svc = new SampleProjectService(prisma as never, { get: () => undefined } as never);
    await svc.seed("org-1", "user-1", NOW);

    const projectData = (tx.project.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(projectData).toMatchObject({ organizationId: "org-1", isSample: true });

    const plan = buildSampleProject(NOW);
    expect(tx.task.create).toHaveBeenCalledTimes(plan.tasks.length);
    for (const call of tx.task.create.mock.calls as unknown as [{ data: Record<string, unknown> }][]) {
      expect(call[0].data).toMatchObject({ projectId: "proj-1", organizationId: "org-1", requestedById: "user-1" });
    }
    expect((tx.file.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data).toMatchObject({
      projectId: "proj-1",
      organizationId: "org-1",
      uploadedById: "user-1",
      type: "LINK",
    });
    expect((tx.projectUpdate.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data).toMatchObject({
      projectId: "proj-1",
      organizationId: "org-1",
      authorId: "user-1",
      fileId: "file-1",
    });
    expect((tx.invoice.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data).toMatchObject({
      projectId: "proj-1",
      organizationId: "org-1",
      invoiceNumber: "INV-0000",
      status: "draft",
    });
  });

  it("does nothing when the workspace already has a sample", async () => {
    const { prisma } = makePrisma();
    prisma.project.findFirst.mockImplementation(() => Promise.resolve({ id: "existing" }) as never);
    const svc = new SampleProjectService(prisma as never, { get: () => undefined } as never);
    await svc.seed("org-1", "user-1", NOW);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
