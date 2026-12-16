import type { ConfigService } from "@nestjs/config";
import { describe, test, expect, beforeEach, mock, setSystemTime } from "bun:test";
import { InvoicesService } from "./invoices.service";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import type { PrismaService } from "../prisma/prisma.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { CreateInvoiceDto } from "./invoices.dto";

// --- Mock helpers ---

interface PrismaArgs {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

const mockContactSync = {
  recordInvoicePaid: mock(() => Promise.resolve()),
};

const mockNotifications = {
  notifyInvoiceSent: mock(() => {}),
};

function makeBasePrisma() {
  return {
    invoice: {
      findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
      findMany: mock((_args: unknown): Promise<unknown[]> => Promise.resolve([])),
      count: mock(() => Promise.resolve(0)),
      create: mock((args: PrismaArgs) =>
        Promise.resolve({ id: "inv-1", ...args.data }),
      ),
      update: mock((args: PrismaArgs) =>
        Promise.resolve({ id: args.where?.id, ...args.data, lineItems: [] }),
      ),
      delete: mock(() => Promise.resolve()),
      groupBy: mock((): Promise<unknown[]> => Promise.resolve([])),
    },
    systemSettings: {
      findUnique: mock((_args: unknown): Promise<unknown> => Promise.resolve(null)),
    },
    invoiceLineItem: {
      deleteMany: mock(() => Promise.resolve({ count: 0 })),
    },
    project: {
      findFirst: mock(() =>
        Promise.resolve({ id: "proj-1", organizationId: "org-1" }),
      ),
      findMany: mock((_args: unknown) => Promise.resolve([] as { id: string }[])),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: 0 })),
    },
    projectClient: {
      findMany: mock((_args: unknown): Promise<unknown[]> => Promise.resolve([])),
      findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
    },
    $transaction: mock((fn: (tx: Record<string, unknown>) => unknown) => {
      // Provide a minimal tx that proxies to the outer mock
      return fn({
        systemSettings: { findUnique: () => Promise.resolve(null) },
        invoice: {
          findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
          create: mock((args: PrismaArgs) =>
            Promise.resolve({ id: "inv-1", ...args.data, lineItems: [] }),
          ),
          update: mock((args: PrismaArgs) =>
            Promise.resolve({
              id: args.where?.id,
              ...args.data,
              lineItems: [],
            }),
          ),
        },
        invoiceLineItem: {
          deleteMany: mock(() => Promise.resolve({ count: 0 })),
        },
      });
    }),
    $queryRaw: mock((): Promise<unknown[]> => Promise.resolve([])),
  };
}

describe("InvoicesService", () => {
  let service: InvoicesService;
  let prisma: ReturnType<typeof makeBasePrisma>;

  const orgId = "org-1";

  const baseLineItem = { description: "Design work", quantity: 1, unitPrice: 5000 };
  const createDto: CreateInvoiceDto = {
    lineItems: [baseLineItem],
    dueDate: undefined,
    notes: undefined,
    projectId: "proj-1",
  };

  beforeEach(() => {
    prisma = makeBasePrisma();
    service = new InvoicesService(
      prisma as unknown as PrismaService,
      mockNotifications as unknown as NotificationsService,
      mockContactSync as never,
      { get: (key: string) => (key === "STRIPE_CURRENCY" ? "eur" : undefined) } as unknown as ConfigService,
    );
    mockContactSync.recordInvoicePaid.mockClear();
  });

  test("create refuses an open potential contract", async () => {
    prisma.project.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "proj-1", organizationId: "org-1", pursuit: { outcome: "open" } } as never),
    );
    await expect(service.create(createDto, orgId)).rejects.toThrow("Mark it won before invoicing");
  });

  test("createUploaded refuses an open potential contract", async () => {
    prisma.project.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "proj-1", organizationId: "org-1", pursuit: { outcome: "open" } } as never),
    );
    await expect(
      service.createUploaded({ projectId: "proj-1", amount: 100 } as never, "file-1", orgId),
    ).rejects.toThrow("Mark it won before invoicing");
  });

  // --- Repeating invoices ---

  function captureCreate(workspace: string | null = null): { data: Record<string, unknown> } {
    const captured: { data: Record<string, unknown> } = { data: {} };
    prisma.$transaction.mockImplementation(async (fn: (tx: Record<string, unknown>) => unknown) =>
      fn({
        systemSettings: { findUnique: () => Promise.resolve({ currency: workspace }) },
        invoice: {
          findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
          create: mock((args: PrismaArgs) => {
            captured.data = args.data ?? {};
            return Promise.resolve({ id: "inv-1", ...args.data, lineItems: [] });
          }),
        },
      }),
    );
    return captured;
  }

  test("create with a repeat schedules the next copy one period out", async () => {
    const captured = captureCreate();
    const before: number = Date.now();
    await service.create({ ...createDto, recurrence: "monthly" }, orgId);
    expect(captured.data.recurrence).toBe("monthly");
    const next: Date = captured.data.nextIssueAt as Date;
    const days: number = (next.getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(27);
    expect(days).toBeLessThanOrEqual(32);
  });

  test("create without a repeat is a one-off", async () => {
    const captured = captureCreate();
    await service.create(createDto, orgId);
    expect(captured.data.recurrence).toBeNull();
    expect(captured.data.nextIssueAt).toBeNull();
  });

  test("on startup, invoices without a currency get the instance currency", async () => {
    const updateMany = mock((_args: unknown) => Promise.resolve({ count: 3 }));
    (prisma.invoice as unknown as { updateMany: typeof updateMany }).updateMany = updateMany;
    expect(await service.stampMissingCurrencies()).toBe(3);
    expect(updateMany).toHaveBeenCalledWith({ where: { currency: null }, data: { currency: "eur" } });
  });

  test("create stamps the instance currency on the invoice", async () => {
    const captured = captureCreate();
    await service.create(createDto, orgId);
    expect(captured.data.currency).toBe("eur");
  });

  test("create stamps the workspace's own currency when it has one", async () => {
    const captured = captureCreate("gbp");
    await service.create(createDto, orgId);
    expect(captured.data.currency).toBe("gbp");
  });

  test("createUploaded stamps the workspace's own currency when it has one", async () => {
    const captured = captureCreate("jpy");
    await service.createUploaded({ projectId: "proj-1", amount: 100 } as never, "file-1", orgId);
    expect(captured.data.currency).toBe("jpy");
  });

  test("a repeating invoice's copy keeps the currency it was issued in", async () => {
    const captured = captureCreate();
    await service.create(createDto, orgId, { recurringFromId: "inv-0", currency: "gbp" });
    expect(captured.data.currency).toBe("gbp");
  });

  test("createUploaded stamps the instance currency on the invoice", async () => {
    const captured = captureCreate();
    await service.createUploaded({ projectId: "proj-1", amount: 100 } as never, "file-1", orgId);
    expect(captured.data.currency).toBe("eur");
  });

  test("create records which repeating invoice a copy came from", async () => {
    const captured = captureCreate();
    await service.create(createDto, orgId, { recurringFromId: "inv-0" });
    expect(captured.data.recurringFromId).toBe("inv-0");
  });

  test("update can stop an invoice repeating", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", lineItems: [] } as never),
    );
    await service.update("inv-1", { recurrence: null }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).toMatchObject({ recurrence: null, nextIssueAt: null });
  });

  test("update can start an invoice repeating", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", lineItems: [] } as never),
    );
    await service.update("inv-1", { recurrence: "weekly" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data?.recurrence).toBe("weekly");
    expect(args.data?.nextIssueAt).toBeInstanceOf(Date);
  });

  test("update leaves the schedule alone when recurrence isn't sent", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "draft", type: "itemized", lineItems: [] } as never),
    );
    await service.update("inv-1", { notes: "hi" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).not.toHaveProperty("recurrence");
    expect(args.data).not.toHaveProperty("nextIssueAt");
  });

  test("cancelling a repeating invoice stops it repeating", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: "monthly", lineItems: [] } as never),
    );
    await service.update("inv-1", { status: "cancelled" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).toMatchObject({ status: "cancelled", recurrence: null, nextIssueAt: null });
  });

  test("create starts the schedule on the chosen day and remembers that day of the month", async () => {
    const captured = captureCreate();
    await service.create({ ...createDto, recurrence: "monthly", nextIssueOn: "2099-01-31" }, orgId);
    expect(captured.data.nextIssueAt).toEqual(new Date("2099-01-31T10:00:00Z"));
    expect(captured.data.recurrenceDay).toBe(31);
  });

  test("a default schedule started on the 31st keeps to month-end instead of drifting to the 28th", async () => {
    setSystemTime(new Date("2027-01-31T15:00:00Z"));
    try {
      const captured = captureCreate();
      await service.create({ ...createDto, recurrence: "monthly" }, orgId);
      expect(captured.data.nextIssueAt).toEqual(new Date("2027-02-28T10:00:00Z"));
      expect(captured.data.recurrenceDay).toBe(31);
    } finally {
      setSystemTime();
    }
  });

  test("the default schedule follows the workspace's date, not UTC's", async () => {
    // 03:00 UTC on Feb 1 is still Jan 31 in New York.
    setSystemTime(new Date("2027-02-01T03:00:00Z"));
    prisma.systemSettings.findUnique.mockImplementation(() => Promise.resolve({ timezone: "America/New_York" }));
    try {
      const captured = captureCreate();
      await service.create({ ...createDto, recurrence: "monthly" }, orgId);
      expect(captured.data.nextIssueAt).toEqual(new Date("2027-02-28T10:00:00Z"));
      expect(captured.data.recurrenceDay).toBe(31);
    } finally {
      setSystemTime();
    }
  });

  test("sending a repeating draft late moves its schedule past today, so no backlog goes out", async () => {
    setSystemTime(new Date("2027-01-25T15:00:00Z"));
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({
        id: "inv-1",
        status: "draft",
        type: "itemized",
        recurrence: "weekly",
        recurrenceDay: 4,
        nextIssueAt: new Date("2027-01-11T10:00:00Z"),
        lineItems: [],
      } as never),
    );
    try {
      await service.update("inv-1", { status: "sent" }, orgId);
      const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
      expect(args.data?.nextIssueAt).toEqual(new Date("2027-02-01T10:00:00Z"));
    } finally {
      setSystemTime();
    }
  });

  test("sending a repeating draft on time leaves its schedule alone", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({
        id: "inv-1",
        status: "draft",
        type: "itemized",
        recurrence: "weekly",
        recurrenceDay: 4,
        nextIssueAt: new Date("2099-01-11T10:00:00Z"),
        lineItems: [],
      } as never),
    );
    await service.update("inv-1", { status: "sent" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).not.toHaveProperty("nextIssueAt");
  });

  test("update with the same repeat it already has leaves the schedule alone", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: "monthly", lineItems: [] } as never),
    );
    await service.update("inv-1", { recurrence: "monthly", notes: "hi" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).not.toHaveProperty("nextIssueAt");
  });

  test("create refuses a next invoice in the past", async () => {
    captureCreate();
    await expect(
      service.create({ ...createDto, recurrence: "monthly", nextIssueOn: "2020-01-01" }, orgId),
    ).rejects.toThrow("The next invoice has to be after today");
  });

  test("create refuses a next invoice today, which would duplicate the one being created", async () => {
    captureCreate();
    const today: string = new Date().toISOString().slice(0, 10);
    await expect(
      service.create({ ...createDto, recurrence: "monthly", nextIssueOn: today }, orgId),
    ).rejects.toThrow("The next invoice has to be after today");
  });

  test("create stores whether copies send themselves", async () => {
    const captured = captureCreate();
    await service.create({ ...createDto, recurrence: "monthly", autoSend: true }, orgId);
    expect(captured.data.autoSend).toBe(true);
  });

  test("an invoice without a project can't send itself, since there's nobody to send it to", async () => {
    captureCreate();
    await expect(
      service.create({ ...createDto, projectId: undefined, recurrence: "monthly", autoSend: true }, orgId),
    ).rejects.toThrow("Only an invoice on a project can send itself");
  });

  test("update can move the next invoice of a repeating invoice", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: "monthly", projectId: "proj-1", lineItems: [] } as never),
    );
    await service.update("inv-1", { nextIssueOn: "2099-03-01" }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).toMatchObject({ nextIssueAt: new Date("2099-03-01T10:00:00Z"), recurrenceDay: 1 });
  });

  test("update can't set a next invoice on an invoice that doesn't repeat", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: null, lineItems: [] } as never),
    );
    await expect(service.update("inv-1", { nextIssueOn: "2099-03-01" }, orgId)).rejects.toThrow(
      "This invoice doesn't repeat",
    );
  });

  test("stopping a repeat also stops it sending itself", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: "monthly", autoSend: true, lineItems: [] } as never),
    );
    await service.update("inv-1", { recurrence: null }, orgId);
    const [args] = prisma.invoice.update.mock.calls[0] as unknown as [PrismaArgs];
    expect(args.data).toMatchObject({ recurrence: null, nextIssueAt: null, recurrenceDay: null, autoSend: false });
  });

  test("create refuses automatic sending on an invoice that doesn't repeat", async () => {
    captureCreate();
    await expect(service.create({ ...createDto, autoSend: true }, orgId)).rejects.toThrow(
      "Only a repeating invoice can send itself",
    );
  });

  test("update refuses automatic sending on an invoice that doesn't repeat", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "itemized", recurrence: null, projectId: "proj-1", lineItems: [] } as never),
    );
    await expect(service.update("inv-1", { autoSend: true }, orgId)).rejects.toThrow(
      "Only a repeating invoice can send itself",
    );
  });

  test("an uploaded invoice can't repeat", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", type: "uploaded", lineItems: [] } as never),
    );
    await expect(service.update("inv-1", { recurrence: "monthly" }, orgId)).rejects.toThrow(
      "Only itemized invoices can repeat",
    );
  });

  // --- Invoice number format ---

  test("first invoice gets number INV-0001", async () => {
    let capturedInvoiceNumber = "";

    prisma.$transaction.mockImplementation(async (fn: (tx: Record<string, unknown>) => unknown) => {
      const tx = {
        systemSettings: { findUnique: () => Promise.resolve(null) },
        invoice: {
          findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
          create: mock((args: PrismaArgs) => {
            capturedInvoiceNumber = args.data?.invoiceNumber as string;
            return Promise.resolve({ id: "inv-1", ...args.data, lineItems: [] });
          }),
        },
      };
      return fn(tx);
    });

    await service.create(createDto, orgId);

    expect(capturedInvoiceNumber).toBe("INV-0001");
  });

  test("invoice number pads to 4 digits (INV-0042 for the 42nd invoice)", async () => {
    let capturedInvoiceNumber = "";

    prisma.$transaction.mockImplementation(async (fn: (tx: Record<string, unknown>) => unknown) => {
      const tx = {
        systemSettings: { findUnique: () => Promise.resolve(null) },
        invoice: {
          findFirst: mock(() =>
            Promise.resolve({ invoiceNumber: "INV-0041" }),
          ),
          create: mock((args: PrismaArgs) => {
            capturedInvoiceNumber = args.data?.invoiceNumber as string;
            return Promise.resolve({ id: "inv-42", ...args.data, lineItems: [] });
          }),
        },
      };
      return fn(tx);
    });

    await service.create(createDto, orgId);

    expect(capturedInvoiceNumber).toBe("INV-0042");
  });

  test("invoice number exceeds 4 digits correctly (INV-10000 for the 10000th)", async () => {
    let capturedInvoiceNumber = "";

    prisma.$transaction.mockImplementation(async (fn: (tx: Record<string, unknown>) => unknown) => {
      const tx = {
        systemSettings: { findUnique: () => Promise.resolve(null) },
        invoice: {
          findFirst: mock(() =>
            Promise.resolve({ invoiceNumber: "INV-9999" }),
          ),
          create: mock((args: PrismaArgs) => {
            capturedInvoiceNumber = args.data?.invoiceNumber as string;
            return Promise.resolve({ id: "inv-big", ...args.data, lineItems: [] });
          }),
        },
      };
      return fn(tx);
    });

    await service.create(createDto, orgId);

    expect(capturedInvoiceNumber).toBe("INV-10000");
  });

  // --- Race condition retry ---

  test("retries on P2002 conflict and succeeds on second attempt", async () => {
    let callCount = 0;

    prisma.$transaction.mockImplementation(async (fn: (tx: Record<string, unknown>) => unknown) => {
      callCount += 1;
      if (callCount === 1) {
        const err = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        throw err;
      }
      // Second attempt succeeds
      const tx = {
        systemSettings: { findUnique: () => Promise.resolve(null) },
        invoice: {
          findFirst: mock((): Promise<unknown> => Promise.resolve(null)),
          create: mock((args: PrismaArgs) =>
            Promise.resolve({ id: "inv-retry", ...args.data, lineItems: [] }),
          ),
        },
      };
      return fn(tx);
    });

    const result = await service.create(createDto, orgId);

    expect(callCount).toBe(2);
    expect(result).toBeDefined();
  });

  test("does not retry on non-P2002 errors", async () => {
    let callCount = 0;

    prisma.$transaction.mockImplementation(async () => {
      callCount += 1;
      const err = Object.assign(new Error("Some other error"), { code: "P2000" });
      throw err;
    });

    try {
      await service.create(createDto, orgId);
      expect(true).toBe(false); // should not reach
    } catch (err) {
      expect((err as { code: string }).code).toBe("P2000");
      expect(callCount).toBe(1);
    }
  });

  test("gives up after 3 P2002 retries and re-throws", async () => {
    prisma.$transaction.mockImplementation(async () => {
      const err = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
      throw err;
    });

    try {
      await service.create(createDto, orgId);
      expect(true).toBe(false);
    } catch (err) {
      expect((err as { code: string }).code).toBe("P2002");
    }
  });

  // --- getStats uses groupBy + $queryRaw (not findMany) ---

  test("getStats calls groupBy and $queryRaw — not findMany", async () => {
    prisma.invoice.groupBy.mockImplementation(() =>
      Promise.resolve([
        { status: "draft", _count: 2 },
        { status: "paid", _count: 1 },
      ]),
    );
    prisma.$queryRaw.mockImplementation(() =>
      Promise.resolve([
        { status: "draft", total: BigInt(10000) },
        { status: "paid", total: BigInt(5000) },
      ]),
    );

    const stats = await service.getStats(orgId);

    expect(prisma.invoice.groupBy).toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalled();
    // findMany must NOT have been called
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(stats.totalInvoices).toBe(3);
  });

  test("getStats computes totalAmount, paidAmount, and outstandingAmount correctly", async () => {
    prisma.invoice.groupBy.mockImplementation(() =>
      Promise.resolve([
        { status: "sent", _count: 1 },
        { status: "paid", _count: 1 },
      ]),
    );
    prisma.$queryRaw.mockImplementation(() =>
      Promise.resolve([
        { status: "sent", total: BigInt(20000) },
        { status: "paid", total: BigInt(8000) },
      ]),
    );

    const stats = await service.getStats(orgId);

    expect(stats.totalAmount).toBe(28000);
    expect(stats.paidAmount).toBe(8000);
    expect(stats.outstandingAmount).toBe(20000);
  });

  test("getStats counts open invoices (sent + overdue) and overdue ones", async () => {
    prisma.invoice.groupBy.mockImplementation(() =>
      Promise.resolve([
        { status: "sent", _count: 2 },
        { status: "overdue", _count: 3 },
        { status: "paid", _count: 4 },
        { status: "draft", _count: 1 },
      ]),
    );
    prisma.$queryRaw.mockImplementation(() => Promise.resolve([]));

    const stats = await service.getStats(orgId);

    expect(stats.openCount).toBe(5);
    expect(stats.overdueCount).toBe(3);
  });

  test("getStats returns zeroes when there are no invoices", async () => {
    prisma.invoice.groupBy.mockImplementation(() => Promise.resolve([]));
    prisma.$queryRaw.mockImplementation(() => Promise.resolve([]));

    const stats = await service.getStats(orgId);

    expect(stats.totalInvoices).toBe(0);
    expect(stats.totalAmount).toBe(0);
    expect(stats.paidAmount).toBe(0);
    expect(stats.outstandingAmount).toBe(0);
  });

  test("getStats reports its currency and how many invoices in other currencies it left out", async () => {
    prisma.systemSettings.findUnique.mockImplementation(() => Promise.resolve({ currency: "gbp" }));
    prisma.invoice.count.mockImplementation(() => Promise.resolve(3));

    const stats = await service.getStats(orgId, "proj-1");

    expect(stats.currency).toBe("gbp");
    expect(stats.otherCurrencyCount).toBe(3);
    expect(prisma.invoice.count).toHaveBeenCalledWith({
      where: {
        organizationId: orgId,
        projectId: "proj-1",
        status: { in: ["sent", "overdue", "paid"] },
        currency: { not: "gbp" },
      },
    });
  });

  // --- findOne ---

  test("findOne throws NotFoundException when invoice does not exist", async () => {
    prisma.invoice.findFirst.mockImplementation(() => Promise.resolve(null));

    try {
      await service.findOne("nonexistent", orgId);
      expect(true).toBe(false);
    } catch (e) {
      expect(e).toBeInstanceOf(NotFoundException);
    }
  });

  // --- update triggers notification when status becomes sent ---

  test("update triggers notifyInvoiceSent when invoice transitions to sent", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "draft", organizationId: orgId }),
    );
    prisma.invoice.update.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "sent", lineItems: [] }),
    );

    await service.update("inv-1", { status: "sent" }, orgId);

    expect(mockNotifications.notifyInvoiceSent).toHaveBeenCalledWith("inv-1");
  });

  test("sending an invoice makes a sample project a real one", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "draft", organizationId: orgId, projectId: "proj-1" }),
    );

    await service.update("inv-1", { status: "sent" }, orgId);

    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: "proj-1", organizationId: orgId, isSample: true },
      data: { isSample: false },
    });
  });

  test("editing a draft leaves the sample project as it is", async () => {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({ id: "inv-1", status: "draft", organizationId: orgId, projectId: "proj-1" }),
    );

    await service.update("inv-1", { notes: "Thanks" }, orgId);

    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });

  // --- marking paid ---

  function sentInvoice(): void {
    prisma.invoice.findFirst.mockImplementation(() =>
      Promise.resolve({
        id: "inv-1",
        status: "sent",
        type: "itemized",
        organizationId: orgId,
        lineItems: [{ description: "Work", quantity: 2, unitPrice: 5000 }],
      }),
    );
  }

  test("marking paid sets paidAt from dto and paidAmount from total", async () => {
    sentInvoice();

    await service.update("inv-1", { status: "paid", paidAt: "2026-09-01" }, orgId);

    const data = (prisma.invoice.update.mock.calls[0][0] as PrismaArgs).data!;
    expect(data.paidAt).toEqual(new Date("2026-09-01T12:00:00.000Z"));
    expect(data.paidAmount).toBe(10000);
    expect(mockContactSync.recordInvoicePaid).toHaveBeenCalledWith("inv-1");
  });

  test("date-only paidAt is stored at noon UTC", async () => {
    sentInvoice();

    await service.update("inv-1", { status: "paid", paidAt: "2026-09-01" }, orgId);

    const data = (prisma.invoice.update.mock.calls[0][0] as PrismaArgs).data!;
    expect((data.paidAt as Date).toISOString()).toBe("2026-09-01T12:00:00.000Z");
  });

  test("full ISO paidAt is stored as given", async () => {
    sentInvoice();

    await service.update("inv-1", { status: "paid", paidAt: "2026-09-01T03:30:00.000Z" }, orgId);

    const data = (prisma.invoice.update.mock.calls[0][0] as PrismaArgs).data!;
    expect((data.paidAt as Date).toISOString()).toBe("2026-09-01T03:30:00.000Z");
  });

  test("marking paid without paidAt uses now", async () => {
    sentInvoice();
    const before = Date.now();

    await service.update("inv-1", { status: "paid" }, orgId);

    const data = (prisma.invoice.update.mock.calls[0][0] as PrismaArgs).data!;
    expect((data.paidAt as Date).getTime()).toBeGreaterThanOrEqual(before);
    expect(data.paidAmount).toBe(10000);
  });

  test("paidAt is ignored when not transitioning to paid", async () => {
    sentInvoice();

    await service.update("inv-1", { notes: "x", paidAt: "2026-09-01" }, orgId);

    const data = (prisma.invoice.update.mock.calls[0][0] as PrismaArgs).data!;
    expect(data.paidAt).toBeUndefined();
    expect(mockContactSync.recordInvoicePaid).not.toHaveBeenCalled();
  });

  test("marking paid succeeds when contact sync fails", async () => {
    sentInvoice();
    mockContactSync.recordInvoicePaid.mockReturnValueOnce(Promise.reject(new Error("boom")));

    const result = await service.update("inv-1", { status: "paid" }, orgId);

    expect(result).toBeDefined();
  });
  // --- findOneMine ---

  describe("findOneMine", () => {
    // The mock honours the status filter the service puts in `where`.
    function invoiceWithStatus(status: string) {
      prisma.invoice.findFirst.mockImplementation(((args: PrismaArgs) => {
        const notIn = (args.where?.status as { notIn?: string[] } | undefined)?.notIn ?? [];
        if (notIn.includes(status)) return Promise.resolve(null);
        return Promise.resolve({ id: "inv-1", status, projectId: "proj-1" });
      }) as never);
      prisma.projectClient.findFirst.mockImplementation(() => Promise.resolve({ id: "pc-1" }) as never);
    }

    test("a sent invoice resolves", async () => {
      invoiceWithStatus("sent");
      const result = await service.findOneMine("inv-1", "user-1", orgId);
      expect(result.id).toBe("inv-1");
    });

    test("a client not on the invoice's project is refused", async () => {
      invoiceWithStatus("sent");
      prisma.projectClient.findFirst.mockImplementation(() => Promise.resolve(null) as never);
      await expect(service.findOneMine("inv-1", "user-1", orgId)).rejects.toBeInstanceOf(ForbiddenException);
    });

    test("an owner or admin can open it without being on the project", async () => {
      invoiceWithStatus("sent");
      prisma.projectClient.findFirst.mockImplementation(() => Promise.resolve(null) as never);
      const result = await service.findOneMine("inv-1", "owner-1", orgId, true);
      expect(result.id).toBe("inv-1");
    });

    for (const status of ["draft", "cancelled"]) {
      test(`a ${status} invoice is not found`, async () => {
        invoiceWithStatus(status);
        await expect(service.findOneMine("inv-1", "user-1", orgId)).rejects.toBeInstanceOf(NotFoundException);
      });
    }
  });

  describe("findMine", () => {
    test("a client only sees invoices from projects they're on", async () => {
      prisma.projectClient.findMany.mockImplementation(() => Promise.resolve([{ projectId: "proj-1" }]) as never);
      await service.findMine("user-1", orgId);
      const args = prisma.invoice.findMany.mock.calls.at(-1)?.[0] as { where: { projectId: { in: string[] } } };
      expect(args.where.projectId.in).toEqual(["proj-1"]);
    });

    test("an owner or admin sees invoices from every live project", async () => {
      prisma.project.findMany.mockImplementation(() => Promise.resolve([{ id: "proj-1" }, { id: "proj-2" }]) as never);
      await service.findMine("owner-1", orgId, 1, 20, undefined, true);
      expect(prisma.project.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizationId: orgId, archivedAt: null } }),
      );
      const args = prisma.invoice.findMany.mock.calls.at(-1)?.[0] as { where: { projectId: { in: string[] } } };
      expect(args.where.projectId.in).toEqual(["proj-1", "proj-2"]);
    });
  });
});
