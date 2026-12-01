import { describe, expect, it, mock } from "bun:test";
import { RecurringInvoiceTask } from "./recurring-invoice.task";

const NOW: Date = new Date("2027-01-15T12:00:00Z");

interface Template {
  id: string;
  organizationId: string;
  projectId: string | null;
  notes: string | null;
  recurrence: string;
  nextIssueAt: Date;
  createdAt: Date;
  dueDate: Date | null;
  lineItems: { description: string; quantity: number; unitPrice: number }[];
}

const RETAINER: Template = {
  id: "inv-1",
  organizationId: "org-1",
  projectId: "proj-1",
  notes: "Monthly retainer",
  recurrence: "monthly",
  nextIssueAt: new Date("2027-01-15T12:00:00Z"),
  createdAt: new Date("2026-12-15T12:00:00Z"),
  dueDate: new Date("2026-12-29T12:00:00Z"),
  lineItems: [{ description: "Retainer", quantity: 1, unitPrice: 150000 }],
};

function build(opts: { templates?: Template[]; claimCount?: number; createFails?: boolean } = {}) {
  const prisma = {
    invoice: {
      findMany: mock((_args: unknown) => Promise.resolve(opts.templates ?? [RETAINER])),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
    },
  };
  const invoices = {
    create: mock((..._args: unknown[]) =>
      opts.createFails ? Promise.reject(new Error("db down")) : Promise.resolve({ id: "inv-2" }),
    ),
  };
  const task: RecurringInvoiceTask = new RecurringInvoiceTask(prisma as never, invoices as never);
  return { task, prisma, invoices };
}

describe("RecurringInvoiceTask", () => {
  it("looks for itemized repeating invoices that are due and not cancelled", async () => {
    const { task, prisma } = build();
    await task.issueDue(NOW);
    const [args] = prisma.invoice.findMany.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args.where).toEqual({
      type: "itemized",
      recurrence: { not: null },
      nextIssueAt: { lte: NOW },
      status: { not: "cancelled" },
    });
  });

  it("moves the schedule on first, so two API instances never issue the same period twice", async () => {
    const { task, prisma } = build();
    await task.issueDue(NOW);
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", nextIssueAt: RETAINER.nextIssueAt },
      data: { nextIssueAt: new Date("2027-02-15T12:00:00Z") },
    });
  });

  it("issues a draft copy with the same items, project, notes and payment terms", async () => {
    const { task, invoices } = build();
    expect(await task.issueDue(NOW)).toBe(1);
    expect(invoices.create).toHaveBeenCalledWith(
      {
        projectId: "proj-1",
        notes: "Monthly retainer",
        // The template was due 14 days after it was created, so the copy is too.
        dueDate: "2027-01-29T12:00:00.000Z",
        lineItems: [{ description: "Retainer", quantity: 1, unitPrice: 150000 }],
      },
      "org-1",
      { recurringFromId: "inv-1" },
    );
  });

  it("issues a copy without a due date when the template has none", async () => {
    const { task, invoices } = build({ templates: [{ ...RETAINER, dueDate: null }] });
    await task.issueDue(NOW);
    const [dto] = invoices.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(dto.dueDate).toBeUndefined();
  });

  it("skips a period another instance already claimed", async () => {
    const { task, invoices } = build({ claimCount: 0 });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(invoices.create).not.toHaveBeenCalled();
  });

  it("puts the schedule back when the copy fails, so the period is retried next hour", async () => {
    const { task, prisma } = build({ createFails: true });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(prisma.invoice.updateMany).toHaveBeenLastCalledWith({
      where: { id: "inv-1", nextIssueAt: new Date("2027-02-15T12:00:00Z") },
      data: { nextIssueAt: RETAINER.nextIssueAt },
    });
  });

  it("keeps going when one copy fails", async () => {
    const second: Template = { ...RETAINER, id: "inv-9" };
    const { task, invoices } = build({ templates: [RETAINER, second], createFails: true });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(invoices.create).toHaveBeenCalledTimes(2);
  });
});
