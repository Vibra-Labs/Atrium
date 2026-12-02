import { describe, expect, it, mock } from "bun:test";
import { BadRequestException } from "@nestjs/common";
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
  recurrenceDay: number | null;
  autoSend: boolean;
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
  recurrenceDay: 15,
  autoSend: false,
  lineItems: [{ description: "Retainer", quantity: 1, unitPrice: 150000 }],
};

function build(
  opts: {
    templates?: Template[];
    claimCount?: number;
    createError?: Error;
    sendFails?: boolean;
    clients?: number;
    timezone?: string;
  } = {},
) {
  const prisma = {
    invoice: {
      findMany: mock((_args: unknown) => Promise.resolve(opts.templates ?? [RETAINER])),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
    },
    projectClient: { count: mock((_args: unknown) => Promise.resolve(opts.clients ?? 1)) },
    systemSettings: {
      findUnique: mock((_args: unknown) => Promise.resolve(opts.timezone ? { timezone: opts.timezone } : null)),
    },
  };
  const invoices = {
    create: mock((..._args: unknown[]) =>
      opts.createError ? Promise.reject(opts.createError) : Promise.resolve({ id: "inv-2" }),
    ),
    update: mock((..._args: unknown[]) =>
      opts.sendFails ? Promise.reject(new Error("send failed")) : Promise.resolve({ id: "inv-2" }),
    ),
  };
  const notifications = {
    notifyRecurringInvoiceReady: mock((_id: string, _couldNotSend?: boolean) => {}),
    notifyRecurringInvoiceStopped: mock((_id: string, _reason: string) => {}),
  };
  const task: RecurringInvoiceTask = new RecurringInvoiceTask(prisma as never, invoices as never, notifications as never);
  return { task, prisma, invoices, notifications };
}

describe("RecurringInvoiceTask", () => {
  it("looks for itemized repeating invoices that are due, sent and not cancelled", async () => {
    const { task, prisma } = build();
    await task.issueDue(NOW);
    const [args] = prisma.invoice.findMany.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args.where).toEqual({
      type: "itemized",
      recurrence: { not: null },
      nextIssueAt: { lte: NOW },
      // A repeating invoice still in draft waits: its later periods mustn't reach the client first.
      status: { notIn: ["draft", "cancelled"] },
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
        // The template was due 14 days after it was created, so the copy is due 14 days after its period.
        dueDate: "2027-01-29T00:00:00.000Z",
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

  it("puts the schedule back, without telling anyone, when a passing error like a database outage fails the copy", async () => {
    const { task, prisma, notifications } = build({ createError: new Error("db down") });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(prisma.invoice.updateMany).toHaveBeenLastCalledWith({
      where: { id: "inv-1", nextIssueAt: new Date("2027-02-15T12:00:00Z") },
      data: { nextIssueAt: RETAINER.nextIssueAt },
    });
    expect(notifications.notifyRecurringInvoiceStopped).not.toHaveBeenCalled();
  });

  it("keeps going when one copy fails", async () => {
    const second: Template = { ...RETAINER, id: "inv-9" };
    const { task, invoices } = build({ templates: [RETAINER, second], createError: new Error("db down") });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(invoices.create).toHaveBeenCalledTimes(2);
  });

  it("schedules from the original day, so a month-end invoice doesn't drift to the 28th", async () => {
    const endOfFeb: Template = { ...RETAINER, nextIssueAt: new Date("2027-02-28T12:00:00Z"), recurrenceDay: 31 };
    const { task, prisma } = build({ templates: [endOfFeb] });
    await task.issueDue(new Date("2027-02-28T13:00:00Z"));
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: "inv-1", nextIssueAt: endOfFeb.nextIssueAt },
      data: { nextIssueAt: new Date("2027-03-31T12:00:00Z") },
    });
  });

  it("tells the team a draft is ready when the invoice doesn't send itself", async () => {
    const { task, invoices, notifications } = build();
    await task.issueDue(NOW);
    expect(invoices.update).not.toHaveBeenCalled();
    expect(notifications.notifyRecurringInvoiceReady).toHaveBeenCalledWith("inv-2", false);
  });

  it("sends the copy to the client when the invoice sends itself", async () => {
    const { task, invoices, notifications } = build({ templates: [{ ...RETAINER, autoSend: true }] });
    await task.issueDue(NOW);
    expect(invoices.update).toHaveBeenCalledWith("inv-2", { status: "sent" }, "org-1");
    expect(notifications.notifyRecurringInvoiceReady).not.toHaveBeenCalled();
  });

  it("falls back to a ready-to-send notice when sending the copy fails", async () => {
    const { task, notifications } = build({ templates: [{ ...RETAINER, autoSend: true }], sendFails: true });
    expect(await task.issueDue(NOW)).toBe(1);
    expect(notifications.notifyRecurringInvoiceReady).toHaveBeenCalledWith("inv-2", true);
  });

  it("leaves the copy as a draft when the project has no clients to send it to", async () => {
    const { task, invoices, notifications } = build({ templates: [{ ...RETAINER, autoSend: true }], clients: 0 });
    await task.issueDue(NOW);
    expect(invoices.update).not.toHaveBeenCalled();
    expect(notifications.notifyRecurringInvoiceReady).toHaveBeenCalledWith("inv-2", true);
  });

  it("dates a late-running copy from its period, not from when the task ran", async () => {
    const { task, invoices } = build();
    await task.issueDue(new Date("2027-01-16T08:00:00Z"));
    const [dto] = invoices.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(dto.dueDate).toBe("2027-01-29T00:00:00.000Z");
  });

  it("stops repeating and tells the team when the invoice can no longer be created", async () => {
    const { task, prisma, notifications } = build({
      createError: new BadRequestException("This is a potential contract. Mark it won before invoicing"),
    });
    expect(await task.issueDue(NOW)).toBe(0);
    expect(prisma.invoice.updateMany).toHaveBeenLastCalledWith({
      where: { id: "inv-1" },
      data: { recurrence: null, nextIssueAt: null, recurrenceDay: null, autoSend: false },
    });
    expect(notifications.notifyRecurringInvoiceStopped).toHaveBeenCalledWith(
      "inv-1",
      "This is a potential contract. Mark it won before invoicing",
    );
  });

  it("counts the payment term from the day the invoice was created in the workspace's timezone", async () => {
    // 01:00 UTC on Jan 2 is still Jan 1 in Los Angeles: due Jan 31 is a 30-day term, not 29.
    const late: Template = {
      ...RETAINER,
      createdAt: new Date("2027-01-02T01:00:00Z"),
      dueDate: new Date("2027-01-31T00:00:00Z"),
      nextIssueAt: new Date("2027-02-01T10:00:00Z"),
    };
    const { task, invoices } = build({ templates: [late], timezone: "America/Los_Angeles" });
    await task.issueDue(new Date("2027-02-01T11:00:00Z"));
    const [dto] = invoices.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(dto.dueDate).toBe("2027-03-03T00:00:00.000Z");
  });
});
