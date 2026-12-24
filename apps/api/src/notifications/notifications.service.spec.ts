import { describe, test, expect, beforeEach, mock } from "bun:test";
import "../common/testing/mock-email";
import { render } from "@react-email/render";
import { NotificationsService } from "./notifications.service";
import type { MailService } from "../mail/mail.service";
import type { PrismaService } from "../prisma/prisma.service";
import type { ConfigService } from "@nestjs/config";
import type { PinoLogger } from "nestjs-pino";
import type { InAppNotificationsService } from "./in-app-notifications.service";
import type { PushService } from "./push.service";
import type { IntegrationDispatcher } from "../integrations/integration-dispatcher.service";

// --- Helpers ---

const mockLogger = {
  info: mock(() => {}),
  warn: mock(() => {}),
  error: mock(() => {}),
};

function makeMailService() {
  return {
    send: mock((_to: string, _subject: string, _html: string, _orgId?: string): Promise<unknown> =>
      Promise.resolve(),
    ),
  };
}

function makeConfig(webUrl = "http://localhost:3000") {
  return {
    get: (key: string, fallback?: string) => {
      if (key === "WEB_URL") return webUrl;
      return fallback;
    },
  };
}

/**
 * Props the service passed to the most recent email render.
 *
 * The `@atrium/email` mock above makes each template an identity function over
 * its props, so `render`'s first argument is the props object under test.
 */
function emailProps<T>(): T {
  const calls = (render as unknown as { mock: { calls: unknown[][] } }).mock
    .calls;
  return calls[calls.length - 1]?.[0] as T;
}

function makeInAppService() {
  return {
    create: mock((): Promise<unknown> => Promise.resolve()),
    createMany: mock((_args: unknown): Promise<unknown> => Promise.resolve()),
    findByUser: mock((): Promise<unknown> => Promise.resolve({ data: [], total: 0, page: 1, limit: 10, totalPages: 0 })),
    unreadCount: mock((): Promise<unknown> => Promise.resolve(0)),
    markRead: mock((): Promise<unknown> => Promise.resolve()),
    markAllRead: mock((): Promise<unknown> => Promise.resolve()),
  };
}

function makePushService() {
  return {
    sendToUser: mock((): Promise<unknown> => Promise.resolve()),
    sendToMany: mock((_userIds: string[], _orgId: string, _payload: unknown): Promise<unknown> =>
      Promise.resolve(),
    ),
    isEnabled: mock((): Promise<unknown> => Promise.resolve(false)),
    getPublicKey: mock((): Promise<unknown> => Promise.resolve("test-key")),
    subscribe: mock((): Promise<unknown> => Promise.resolve()),
    unsubscribe: mock((): Promise<unknown> => Promise.resolve()),
  };
}

function makeDispatcher() {
  return { dispatch: mock((_input: Record<string, unknown>) => {}) };
}

/** Inputs passed to IntegrationDispatcher.dispatch, keyed by event. */
function dispatched(dispatcher: ReturnType<typeof makeDispatcher>, event: string): Record<string, unknown> | undefined {
  return dispatcher.dispatch.mock.calls.map((c) => c[0]).find((i) => i.event === event);
}

function makePrisma(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      findUnique: mock((): Promise<unknown> => Promise.resolve({ name: "Mia" })),
    },
    project: {
      findUnique: mock((): Promise<unknown> => Promise.resolve({ name: "Test Project", organizationId: "org-1" }),
      ),
    },
    projectClient: {
      findMany: mock((): Promise<unknown> => Promise.resolve([
          { user: { id: "user-1", name: "Alice", email: "alice@example.com" } },
          { user: { id: "user-2", name: "Bob", email: "bob@example.com" } },
        ]),
      ),
    },
    invoice: {
      findUnique: mock((): Promise<unknown> => Promise.resolve({
          id: "inv-1",
          invoiceNumber: "INV-0001",
          projectId: "proj-1",
          organizationId: "org-1",
          type: "itemized",
          dueDate: new Date("2025-03-01"),
          lineItems: [
            { quantity: 2, unitPrice: 5000 },
            { quantity: 1, unitPrice: 3000 },
          ],
        }),
      ),
    },
    ...overrides,
  };
}

describe("NotificationsService", () => {
  let service: NotificationsService;
  let mail: ReturnType<typeof makeMailService>;
  let prisma: ReturnType<typeof makePrisma>;
  let inApp: ReturnType<typeof makeInAppService>;
  let push: ReturnType<typeof makePushService>;
  let dispatcher: ReturnType<typeof makeDispatcher>;

  beforeEach(() => {
    // render is mocked at module scope, so its call log outlives each test
    (render as unknown as { mockClear: () => void }).mockClear();
    mail = makeMailService();
    prisma = makePrisma();
    inApp = makeInAppService();
    push = makePushService();
    dispatcher = makeDispatcher();
    service = new NotificationsService(
      mail as unknown as MailService,
      prisma as unknown as PrismaService,
      makeConfig() as unknown as ConfigService,
      inApp as unknown as InAppNotificationsService,
      push as unknown as PushService,
      mockLogger as unknown as PinoLogger,
      dispatcher as unknown as IntegrationDispatcher,
    );
  });

  // --- notifyProjectUpdate ---

  test("notifyProjectUpdate sends emails to all project clients in parallel", async () => {
    const sendPromise = new Promise<void>((resolve) => {
      setTimeout(resolve, 50);
    });

    service.notifyProjectUpdate("proj-1", "We finished the homepage", { updateId: "upd-1", authorId: "user-1" });

    await sendPromise;

    expect(mail.send).toHaveBeenCalledTimes(2);

    const calls = mail.send.mock.calls;
    const recipients = calls.map((c: unknown[]) => c[0]);
    expect(recipients).toContain("alice@example.com");
    expect(recipients).toContain("bob@example.com");
  });

  test("notifyProjectUpdate creates in-app notifications", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "We finished the homepage", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
  });

  test("notifyProjectUpdate sends push notifications", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "We finished the homepage", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(push.sendToMany).toHaveBeenCalledTimes(1);
  });

  test("notifyProjectUpdate does nothing when project is not found", async () => {
    prisma.project.findUnique.mockImplementation(() => Promise.resolve(null));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("nonexistent", "Update content", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(mail.send).not.toHaveBeenCalled();
    expect(inApp.createMany).not.toHaveBeenCalled();
  });

  test("notifyProjectUpdate does nothing when project has no clients", async () => {
    prisma.projectClient.findMany.mockImplementation(() => Promise.resolve([]));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Update content", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(mail.send).not.toHaveBeenCalled();
  });

  test("notifyProjectUpdate is fire-and-forget — does not throw on email failure", async () => {
    mail.send.mockImplementation(() => Promise.reject(new Error("SMTP error")));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    // Must not throw synchronously
    expect(() => service.notifyProjectUpdate("proj-1", "Update", { updateId: "upd-1", authorId: "user-1" })).not.toThrow();

    await done;
    // Logger should have warned
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  // --- notifyTaskCreated ---

  test("notifyTaskCreated sends emails with task title to all clients", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyTaskCreated("proj-1", "Design homepage hero section", { taskId: "task-1", actorId: "user-1" });

    await done;

    expect(mail.send).toHaveBeenCalledTimes(2);

    const subjectCall = mail.send.mock.calls[0];
    expect(subjectCall[1]).toContain("Design homepage hero section");
  });

  test("notifyTaskCreated includes due date when provided", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    const dueDate = new Date("2025-06-15");
    service.notifyTaskCreated("proj-1", "Deploy to production", { taskId: "task-1", actorId: "user-1" }, dueDate);

    await done;

    expect(mail.send).toHaveBeenCalledTimes(2);
  });

  test("notifyTaskCreated is fire-and-forget — does not throw when emails fail", async () => {
    mail.send.mockImplementation(() => Promise.reject(new Error("Connection refused")));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(() =>
      service.notifyTaskCreated("proj-1", "New task", { taskId: "task-1", actorId: "user-1" }, new Date()),
    ).not.toThrow();

    await done;
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  // --- notifyInvoiceSent ---

  test("notifyInvoiceSent sends emails to all project clients", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    expect(mail.send).toHaveBeenCalledTimes(2);
  });

  test("notifyInvoiceSent calculates correct total from line items (in cents)", async () => {
    // lineItems: [2 * 5000, 1 * 3000] = 13000 cents = $130.00
    let capturedSubject = "";

    mail.send.mockImplementation(async (_to: string, subject: string) => {
      capturedSubject = subject;
    });

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    // Subject should contain the amount formatted as dollars
    expect(capturedSubject).toContain("$130.00");
  });

  test("notifyInvoiceSent formats the amount in the invoice's own currency", async () => {
    const base = (await prisma.invoice.findUnique()) as Record<string, unknown>;
    prisma.invoice.findUnique.mockImplementationOnce(() => Promise.resolve({ ...base, currency: "eur" }) as never);
    let capturedSubject = "";
    mail.send.mockImplementation(async (_to: string, subject: string) => {
      capturedSubject = subject;
    });

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));
    service.notifyInvoiceSent("inv-1");
    await done;

    expect(capturedSubject).toContain("€130.00");
  });

  test("notifyInvoiceSent does nothing when invoice is not found", async () => {
    prisma.invoice.findUnique.mockImplementation(() => Promise.resolve(null));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("nonexistent");

    await done;

    expect(mail.send).not.toHaveBeenCalled();
  });

  test("notifyInvoiceSent does nothing when invoice has no projectId", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: "inv-2",
        invoiceNumber: "INV-0002",
        projectId: null,
        organizationId: "org-1",
        type: "itemized",
        dueDate: null,
        lineItems: [],
      }),
    );

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-2");

    await done;

    expect(mail.send).not.toHaveBeenCalled();
  });

  test("notifyInvoiceSent failure for one client does not prevent others", async () => {
    // First send throws, second succeeds
    let sendCount = 0;
    mail.send.mockImplementation(async () => {
      sendCount += 1;
      if (sendCount === 1) throw new Error("Recipient rejected");
    });

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    // Both were attempted (Promise.allSettled ensures non-blocking)
    expect(sendCount).toBe(2);
  });

  test("notifyInvoiceSent links the email to the invoices tab, not /portal/invoices", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    expect(render).toHaveBeenCalled();
    expect(emailProps<{ portalUrl: string }>().portalUrl).toBe(
      "http://localhost:3000/portal/projects/proj-1?tab=invoices",
    );
  });

  test("notifyInvoiceSent points the in-app notification at the invoices tab", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    expect((inApp.createMany.mock.calls[0][0] as Record<string, unknown>[])[0]).toMatchObject({
      link: "/portal/projects/proj-1?tab=invoices",
    });
  });

  test("notifyInvoiceSent does not double the slash when WEB_URL has a trailing one", async () => {
    service = new NotificationsService(
      mail as unknown as MailService,
      prisma as unknown as PrismaService,
      makeConfig("https://app.example.com/") as unknown as ConfigService,
      inApp as unknown as InAppNotificationsService,
      push as unknown as PushService,
      mockLogger as unknown as PinoLogger,
      dispatcher as unknown as IntegrationDispatcher,
    );
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    expect(render).toHaveBeenCalled();
    expect(emailProps<{ portalUrl: string }>().portalUrl).toBe(
      "https://app.example.com/portal/projects/proj-1?tab=invoices",
    );
  });

  test("notifyInvoiceSent is fire-and-forget — does not throw on failure", async () => {
    mail.send.mockImplementation(() => Promise.reject(new Error("Network failure")));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    expect(() => service.notifyInvoiceSent("inv-1")).not.toThrow();

    await done;
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  // --- createInAppAndPush argument verification ---

  test("notifyProjectUpdate passes correct in-app notification data", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Short update", { updateId: "upd-1", authorId: "user-1" });

    await done;

    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall).toHaveLength(2); // Two clients
    expect(createCall[0]).toMatchObject({
      userId: "user-1",
      organizationId: "org-1",
      type: "project_update",
      title: "New update on Test Project",
      message: "Short update",
      link: "/portal/projects/proj-1",
    });
  });

  test("notifyProjectUpdate truncates long messages to 100 chars", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));
    const longContent = "A".repeat(150);

    service.notifyProjectUpdate("proj-1", longContent, { updateId: "upd-1", authorId: "user-1" });

    await done;

    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall[0].message).toBe("A".repeat(100) + "…");
  });

  test("notifyProjectUpdate passes correct push payload", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Push test", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(push.sendToMany).toHaveBeenCalledTimes(1);
    const [userIds, orgId, payload] = push.sendToMany.mock.calls[0];
    expect(userIds).toEqual(["user-1", "user-2"]);
    expect<unknown>(orgId).toBe("org-1");
    expect(payload).toMatchObject({
      title: "New update on Test Project",
      message: "Push test",
      link: "/portal/projects/proj-1",
    });
  });

  test("notifyTaskCreated creates in-app notifications with task title as message", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyTaskCreated("proj-1", "Design hero section", { taskId: "task-1", actorId: "user-1" });

    await done;

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall[0]).toMatchObject({
      type: "task_created",
      title: "New task on Test Project",
      message: "Design hero section",
      link: "/portal/projects/proj-1?tab=tasks",
    });
  });

  test("notifyInvoiceSent creates in-app notifications with amount and due date", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-1");

    await done;

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall[0]).toMatchObject({
      type: "invoice_sent",
      title: "Invoice INV-0001",
    });
    expect(createCall[0].message).toContain("$130.00");
  });

  // --- dashboard-side deep links ---

  test("notifyInvoicePaid points admins at the invoices tab", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: "inv-1",
        invoiceNumber: "INV-0001",
        organizationId: "org-1",
        project: { id: "proj-1", name: "Test Project" },
        lineItems: [{ quantity: 1, unitPrice: 5000 }],
      }),
    );
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([
          { userId: "admin-1", user: { name: "Ada", email: "ada@example.com" } },
        ]),
      ),
    };
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoicePaid("inv-1");

    await done;

    expect(render).toHaveBeenCalled();
    expect(emailProps<{ dashboardUrl: string }>().dashboardUrl).toBe(
      "http://localhost:3000/dashboard/projects/proj-1?tab=invoices",
    );
    expect((inApp.createMany.mock.calls[0][0] as Record<string, unknown>[])[0]).toMatchObject({
      link: "/dashboard/projects/proj-1?tab=invoices",
    });
  });

  test("notifyRecurringInvoiceReady tells admins a draft copy is waiting, in-app and by email", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: "inv-2",
        invoiceNumber: "INV-0002",
        organizationId: "org-1",
        type: "itemized",
        project: { id: "proj-1", name: "Test Project" },
        lineItems: [{ quantity: 1, unitPrice: 150000 }],
      }),
    );
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([
          { userId: "admin-1", user: { name: "Ada", email: "ada@example.com" } },
        ]),
      ),
    };
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyRecurringInvoiceReady("inv-2");

    await done;

    expect(emailProps<{ invoiceNumber: string; dashboardUrl: string }>()).toMatchObject({
      invoiceNumber: "INV-0002",
      dashboardUrl: "http://localhost:3000/dashboard/projects/proj-1?tab=invoices",
    });
    expect(mail.send.mock.calls.at(-1)?.[1]).toBe("Invoice INV-0002 is ready to send");
    expect((inApp.createMany.mock.calls[0][0] as Record<string, unknown>[])[0]).toMatchObject({
      userId: "admin-1",
      type: "invoice_ready",
      link: "/dashboard/projects/proj-1?tab=invoices",
    });
  });

  test("notifyRecurringInvoiceReady says when a copy that should have sent itself couldn't", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: "inv-2",
        invoiceNumber: "INV-0002",
        organizationId: "org-1",
        type: "itemized",
        project: { id: "proj-1", name: "Test Project" },
        lineItems: [{ quantity: 1, unitPrice: 150000 }],
      }),
    );
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([
          { userId: "admin-1", user: { name: "Ada", email: "ada@example.com" } },
        ]),
      ),
    };
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyRecurringInvoiceReady("inv-2", true);

    await done;

    expect(emailProps<{ couldNotSend: boolean }>().couldNotSend).toBe(true);
    expect(mail.send.mock.calls.at(-1)?.[1]).toBe("Invoice INV-0002 couldn't be sent automatically");
  });

  test("notifyRecurringInvoiceStopped tells admins in-app why a repeating invoice stopped", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({ invoiceNumber: "INV-0001", organizationId: "org-1", projectId: "proj-1" }),
    );
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([{ userId: "admin-1" }])),
    };
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyRecurringInvoiceStopped("inv-1", "Mark it won before invoicing");

    await done;

    const [row] = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(row).toMatchObject({
      userId: "admin-1",
      type: "invoice_repeat_stopped",
      title: "Invoice INV-0001 stopped repeating",
      link: "/dashboard/projects/proj-1?tab=invoices",
    });
    expect(row.message).toContain("Mark it won before invoicing");
  });

  test("notifyTaskAssigned points the assignee at the tasks tab", async () => {
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyTaskAssigned("Design hero", "proj-1", "org-1", "member-1", { taskId: "task-1", actorId: "user-1" });

    await done;

    expect((inApp.createMany.mock.calls[0][0] as Record<string, unknown>[])[0]).toMatchObject({
      userId: "member-1",
      link: "/dashboard/projects/proj-1?tab=tasks",
    });
  });

  test("notifyClientRequestCreated points admins at the tasks tab", async () => {
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([{ userId: "admin-1" }])),
    };
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyClientRequestCreated("proj-1", "org-1", "New request", "Alice", { taskId: "task-1", actorId: "client-1" });

    await done;

    expect((inApp.createMany.mock.calls[0][0] as Record<string, unknown>[])[0]).toMatchObject({
      link: "/dashboard/projects/proj-1?tab=tasks",
    });
  });

  // --- notifyComment ---

  test("notifyComment from client notifies org owners/admins", async () => {
    // Mock member lookup for admins
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([
          { userId: "admin-1" },
          { userId: "admin-2" },
        ]),
      ),
    };

    await service.notifyComment(
      "proj-1",
      "org-1",
      "client-1",
      "member",
      "Client comment content",
      "update", { commentId: "c-1", targetId: "target-1" },
    );

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall).toHaveLength(2);
    expect(createCall[0]).toMatchObject({
      userId: "admin-1",
      organizationId: "org-1",
      type: "comment",
      link: "/dashboard/projects/proj-1",
    });
    expect(createCall[0].message).toBe("Client comment content");
  });

  test("notifyComment does not notify clients about a comment on an internal update", async () => {
    await service.notifyComment("proj-1", "org-1", "user-1", "admin", "Margin is thin", "update", { commentId: "c-1", targetId: "target-1" }, undefined, true);
    expect(inApp.createMany).not.toHaveBeenCalled();
  });

  test("notifyComment does not notify clients about a comment on an internal task", async () => {
    await service.notifyComment(
      "proj-1", "org-1", "user-1", "admin", "Internal note", "task", { commentId: "c-1", targetId: "target-1" },
      { requestedById: null, assigneeId: null }, true,
    );
    expect(inApp.createMany).not.toHaveBeenCalled();
  });

  test("notifyComment from admin on an update notifies project clients (excluding author)", async () => {
    await service.notifyComment(
      "proj-1",
      "org-1",
      "user-1", // admin who is also in the client list
      "admin",
      "Admin reply",
      "update", { commentId: "c-1", targetId: "target-1" },
    );

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    // user-1 is excluded because they're the author, so only user-2
    expect(createCall).toHaveLength(1);
    expect(createCall[0]).toMatchObject({
      userId: "user-2",
      type: "comment",
      link: "/portal/projects/proj-1",
    });
  });

  test("notifyComment from admin on a task notifies the task requester only", async () => {
    (prisma as any).member = {
      findFirst: mock((): Promise<unknown> => Promise.resolve({ role: "member" }), // requester is a portal client
      ),
    };

    await service.notifyComment(
      "proj-1",
      "org-1",
      "admin-1",
      "admin",
      "Admin reply on task",
      "task", { commentId: "c-1", targetId: "target-1" },
      { requestedById: "client-1", assigneeId: null },
    );

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall).toHaveLength(1);
    expect(createCall[0]).toMatchObject({
      userId: "client-1",
      type: "comment",
      link: "/portal/projects/proj-1",
    });
  });

  test("notifyComment from admin on a task with no requester falls back to project clients", async () => {
    await service.notifyComment(
      "proj-1",
      "org-1",
      "admin-1",
      "admin",
      "Reply on agency-owned task",
      "task", { commentId: "c-1", targetId: "target-1" },
      { requestedById: null, assigneeId: null },
    );

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    const recipientIds = createCall.map((n) => n.userId as string).sort();
    expect(recipientIds).toEqual(["user-1", "user-2"]);
    expect(createCall[0]).toMatchObject({
      type: "comment",
      link: "/portal/projects/proj-1",
    });
  });

  test("notifyComment from client on a task notifies assignee + admins (dedup, exclude author)", async () => {
    (prisma as any).member = {
      findMany: mock((): Promise<unknown> => Promise.resolve([{ userId: "admin-1" }, { userId: "admin-2" }]),
      ),
    };

    await service.notifyComment(
      "proj-1",
      "org-1",
      "client-1",
      "member",
      "Client comment on task",
      "task", { commentId: "c-1", targetId: "target-1" },
      { requestedById: "client-1", assigneeId: "admin-1" },
    );

    expect(inApp.createMany).toHaveBeenCalledTimes(1);
    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    const userIds = createCall.map((n) => n.userId as string);
    // assignee + admins, deduplicated, author excluded
    expect(userIds.sort()).toEqual(["admin-1", "admin-2"]);
    expect(createCall[0]).toMatchObject({
      type: "comment",
      link: "/dashboard/projects/proj-1",
    });
  });

  test("notifyComment does nothing when project not found", async () => {
    prisma.project.findUnique.mockImplementation(() => Promise.resolve(null));

    await service.notifyComment(
      "nonexistent",
      "org-1",
      "user-1",
      "admin",
      "Comment",
      "update", { commentId: "c-1", targetId: "target-1" },
    );

    expect(inApp.createMany).not.toHaveBeenCalled();
  });

  test("notifyComment truncates long content to 100 chars", async () => {
    const longContent = "B".repeat(150);

    await service.notifyComment(
      "proj-1",
      "org-1",
      "user-1",
      "admin",
      longContent,
      "update", { commentId: "c-1", targetId: "target-1" },
    );

    const createCall = inApp.createMany.mock.calls[0][0] as Record<string, unknown>[];
    expect(createCall[0].message).toBe("B".repeat(100) + "…");
  });

  // --- in-app/push failure isolation ---

  test("in-app failure does not prevent email sending", async () => {
    inApp.createMany.mockImplementation(() => Promise.reject(new Error("DB error")));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Update despite in-app failure", { updateId: "upd-1", authorId: "user-1" });

    await done;

    // Emails should still be sent
    expect(mail.send).toHaveBeenCalledTimes(2);
  });

  test("push failure does not prevent email sending", async () => {
    push.sendToMany.mockImplementation(() => Promise.reject(new Error("Push error")));

    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Update despite push failure", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(mail.send).toHaveBeenCalledTimes(2);
  });
  // --- integrations ---

  test("notifyProjectUpdate dispatches project.update_posted even without clients", async () => {
    prisma.projectClient.findMany.mockImplementation(() => Promise.resolve([]));
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyProjectUpdate("proj-1", "Homepage shipped", { updateId: "upd-1", authorId: "user-1" });

    await done;

    expect(dispatched(dispatcher, "project.update_posted")).toMatchObject({
      organizationId: "org-1",
      projectId: "proj-1",
      actorId: "user-1",
      data: { updateId: "upd-1" },
      title: "New update on Test Project",
      detail: "Homepage shipped",
      path: "/dashboard/projects/proj-1",
    });
  });

  test("notifyInvoiceSent dispatches invoices that have no project", async () => {
    prisma.invoice.findUnique.mockImplementation(() =>
      Promise.resolve({
        id: "inv-2", invoiceNumber: "INV-0002", projectId: null, organizationId: "org-1",
        type: "itemized", dueDate: null, lineItems: [{ quantity: 1, unitPrice: 2500 }],
      }),
    );
    const done = new Promise<void>((resolve) => setTimeout(resolve, 50));

    service.notifyInvoiceSent("inv-2");

    await done;

    expect(dispatched(dispatcher, "invoice.sent")).toMatchObject({
      projectId: null,
      title: "Invoice INV-0002 sent",
      detail: "$25.00",
      data: { invoiceNumber: "INV-0002", amountCents: 2500 },
      path: "/dashboard",
    });
  });

  test("notifyClientRequestCreated dispatches with the client as actor", () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown[]> => Promise.resolve([])) };

    service.notifyClientRequestCreated("proj-1", "org-1", "Add a pricing page", "Alice", { taskId: "task-1", actorId: "client-1" });

    expect(dispatched(dispatcher, "client_request.created")).toMatchObject({
      organizationId: "org-1",
      projectId: "proj-1",
      actorId: "client-1",
      actorName: "Alice",
      data: { taskId: "task-1", taskTitle: "Add a pricing page" },
      detail: "Add a pricing page",
      path: "/dashboard/projects/proj-1?tab=tasks",
    });
  });

  test("notifyFormSubmitted dispatches form.submitted with the client as actor", () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown[]> => Promise.resolve([])) };

    service.notifyFormSubmitted("proj-1", "org-1", "Kickoff questionnaire", "Alice", false);

    expect(dispatched(dispatcher, "form.submitted")).toMatchObject({
      organizationId: "org-1",
      projectId: "proj-1",
      actorName: "Alice",
      title: 'Alice answered "Kickoff questionnaire"',
      path: "/dashboard/projects/proj-1?tab=forms",
    });
  });

  test("notifyFormSubmitted says when a client changed answers they'd already sent", () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown[]> => Promise.resolve([])) };

    service.notifyFormSubmitted("proj-1", "org-1", "Kickoff questionnaire", "Alice", true);

    expect(dispatched(dispatcher, "form.submitted")).toMatchObject({
      title: 'Alice updated their answers to "Kickoff questionnaire"',
      data: { title: "Kickoff questionnaire", edited: true },
    });
  });

  test("notifyFormRequested dispatches form.sent once the form is loaded", async () => {
    (prisma as any).projectForm = {
      findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "Kickoff questionnaire", projectId: "proj-1", organizationId: "org-1" })),
    };

    service.notifyFormRequested("form-1");
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatched(dispatcher, "form.sent")).toMatchObject({
      organizationId: "org-1",
      projectId: "proj-1",
      title: "Form sent on Test Project",
      detail: "Kickoff questionnaire",
      path: "/dashboard/projects/proj-1?tab=forms",
    });
  });

  test("notifyTaskStatusChanged dispatches the readable status", () => {
    service.notifyTaskStatusChanged("t1", "Logo", "proj-1", "org-1", "in_progress", null, null, "user-1");

    expect(dispatched(dispatcher, "task.status_changed")).toMatchObject({
      title: '"Logo" is now In Progress',
      actorId: "user-1",
      data: { taskId: "t1", status: "in_progress" },
    });
  });

  test("notifyTaskCreated dispatches task.created with the task id and creator", async () => {
    prisma.projectClient.findMany.mockImplementation(() => Promise.resolve([]));
    service.notifyTaskCreated("proj-1", "Logo", { taskId: "task-1", actorId: "user-1" });
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatched(dispatcher, "task.created")).toMatchObject({
      actorId: "user-1",
      data: { taskId: "task-1", taskTitle: "Logo" },
    });
  });

  test("notifyTaskAssigned dispatches task.assigned with the task id and who assigned it", async () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown[]> => Promise.resolve([])) };
    service.notifyTaskAssigned("Logo", "proj-1", "org-1", "member-1", { taskId: "task-1", actorId: "user-1" });
    await new Promise((r) => setTimeout(r, 10));

    expect(dispatched(dispatcher, "task.assigned")).toMatchObject({
      actorId: "user-1",
      data: { taskId: "task-1", taskTitle: "Logo", assignee: { id: "member-1" } },
    });
  });

  test("notifyStripeDisconnected dispatches a workspace-level event", () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown[]> => Promise.resolve([])) };

    service.notifyStripeDisconnected("org-1");

    expect(dispatched(dispatcher, "payments.stripe_disconnected")).toMatchObject({
      organizationId: "org-1",
      projectId: null,
    });
  });

  test("notifyComment dispatches the full comment with the author as actor", async () => {
    (prisma as any).member = { findMany: mock((): Promise<unknown> => Promise.resolve([{ userId: "admin-1" }])) };
    const long = "x".repeat(300);

    await service.notifyComment("proj-1", "org-1", "client-1", "member", long, "update", { commentId: "c-1", targetId: "target-1" });

    expect(dispatched(dispatcher, "comment.created")).toMatchObject({
      actorId: "client-1",
      detail: long,
      data: { targetType: "update", fromClient: true, commentId: "c-1", targetId: "target-1" },
    });
  });
});

function build(overrides: Record<string, unknown>): { mail: ReturnType<typeof makeMailService>; service: NotificationsService } {
  (render as unknown as { mockClear: () => void }).mockClear();
  const mail = makeMailService();
  const service = new NotificationsService(
    mail as unknown as MailService,
    makePrisma(overrides) as unknown as PrismaService,
    makeConfig() as unknown as ConfigService,
    makeInAppService() as unknown as InAppNotificationsService,
    makePushService() as unknown as PushService,
    mockLogger as unknown as PinoLogger,
    makeDispatcher() as unknown as IntegrationDispatcher,
  );
  return { mail, service };
}

describe("deliverable notifications", () => {

  test("approval request uses approval wording, the agency note and a doc deep link", async () => {
    const { mail, service } = build({
      document: {
        findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "Homepage", type: "deliverable", projectId: "proj-1", organizationId: "org-1", requestNote: "First pass" }),
        ),
      },
    });

    service.notifyDocumentUploaded("doc-1");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).toHaveBeenCalledWith("alice@example.com", "Homepage needs your approval — Test Project", expect.any(String), "org-1");
    expect(emailProps<Record<string, unknown>>()).toEqual(
      expect.objectContaining({
        variant: "approval",
        note: "First pass",
        portalUrl: "http://localhost:3000/portal/projects/proj-1?tab=files&doc=doc-1",
      }),
    );
  });

  test("changes requested is worded for the agency and carries the client's note", async () => {
    const { mail, service } = build({
      document: {
        findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "Homepage", type: "deliverable", projectId: "proj-1", organizationId: "org-1" }),
        ),
      },
      user: { findUnique: mock((): Promise<unknown> => Promise.resolve({ name: "Elena" })) },
      documentResponse: { findFirst: mock((): Promise<unknown> => Promise.resolve({ reason: "Bigger logo" })) },
      member: {
        findMany: mock((): Promise<unknown> => Promise.resolve([{ userId: "admin-1", user: { name: "Ed", email: "ed@agency.com" } }]),
        ),
      },
    });

    service.notifyDocumentResponded("doc-1", "client-1", "declined");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).toHaveBeenCalledWith("ed@agency.com", "Elena requested changes on Homepage", expect.any(String), "org-1");
    expect(emailProps<Record<string, unknown>>()).toEqual(
      expect.objectContaining({ action: "requested changes on", reason: "Bigger logo" }),
    );
  });

  test("reminder uses approval wording and a doc deep link", async () => {
    const { mail, service } = build({
      document: {
        findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "Homepage", type: "deliverable", projectId: "proj-1", organizationId: "org-1", expiresAt: null, responses: [], signatureFields: [] }),
        ),
      },
    });

    service.notifyDocumentReminder("doc-1");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).toHaveBeenCalledWith("alice@example.com", "Reminder: Homepage is waiting for your approval", expect.any(String), "org-1");
    expect(emailProps<Record<string, unknown>>()).toEqual(
      expect.objectContaining({
        variant: "approval",
        portalUrl: "http://localhost:3000/portal/projects/proj-1?tab=files&doc=doc-1",
      }),
    );
  });

  test("reminds only clients who still have a field to sign", async () => {
    const { mail, service } = build({
      document: {
        findUnique: mock((): Promise<unknown> => Promise.resolve({
          title: "MSA", type: "contract", projectId: "proj-1", organizationId: "org-1", expiresAt: null,
          responses: [{ userId: "alice-id", action: "signed", fieldId: "f1" }],
          signatureFields: [{ id: "f1", assignedTo: null }, { id: "f2", assignedTo: "staff-1" }],
        })),
      },
    });

    service.notifyDocumentReminder("doc-1");
    await new Promise((r) => setTimeout(r, 10));

    // Only the staff countersign field is open, so no client is reminded.
    expect(mail.send).not.toHaveBeenCalled();
  });

  test("contracts keep the existing wording", async () => {
    const { mail, service } = build({
      document: {
        findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "MSA", type: "contract", projectId: "proj-1", organizationId: "org-1", requestNote: null }),
        ),
      },
    });

    service.notifyDocumentUploaded("doc-1");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).toHaveBeenCalledWith("alice@example.com", "New contract on Test Project: MSA", expect.any(String), "org-1");
    expect(emailProps<{ portalUrl: string }>().portalUrl).toBe("http://localhost:3000/portal/projects/proj-1?tab=files");
  });
});

describe("form request notifications", () => {
  const FORM = { projectForm: { findUnique: mock((): Promise<unknown> => Promise.resolve({ title: "Kickoff questionnaire", projectId: "proj-1", organizationId: "org-1" })) } };

  test("emails each client a link straight to the form", async () => {
    const { mail, service } = build(FORM);

    service.notifyFormRequested("form-1");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).toHaveBeenCalledWith("alice@example.com", "Please fill in: Kickoff questionnaire", expect.any(String), "org-1");
    expect(mail.send).toHaveBeenCalledWith("bob@example.com", "Please fill in: Kickoff questionnaire", expect.any(String), "org-1");
    expect(emailProps<Record<string, unknown>>()).toEqual(
      expect.objectContaining({
        formTitle: "Kickoff questionnaire",
        projectName: "Test Project",
        portalUrl: "http://localhost:3000/portal/projects/proj-1/forms/form-1",
      }),
    );
  });

  test("sends nothing when the form is gone", async () => {
    const { mail, service } = build({ projectForm: { findUnique: mock((): Promise<unknown> => Promise.resolve(null)) } });

    service.notifyFormRequested("form-x");
    await new Promise((r) => setTimeout(r, 10));

    expect(mail.send).not.toHaveBeenCalled();
  });
});

describe("signing link email", () => {
  const OVERRIDES = {
    document: {
      findUnique: mock((): Promise<unknown> => Promise.resolve({
        title: "MSA", type: "contract", organizationId: "org-1", project: { name: "Test Project" },
      })),
    },
    user: { findUnique: mock((): Promise<unknown> => Promise.resolve({ name: "Alice", email: "alice@example.com" })) },
    organization: { findUnique: mock((): Promise<unknown> => Promise.resolve({ name: "Acme Studio" })) },
  };

  test("emails the link only to the client it was made for", async () => {
    const { mail, service } = build(OVERRIDES);
    const sendAuthEmail = mock((_to: string, _subject: string, _html: string) => Promise.resolve({ sent: true, viaOrgConfig: false }));
    (mail as unknown as { sendAuthEmail: typeof sendAuthEmail }).sendAuthEmail = sendAuthEmail;

    const sent: boolean = await service.sendSigningLinkEmail("doc-1", "user-1", "a".repeat(64), new Date("2027-01-31T00:00:00Z"));

    expect(sent).toBe(true);
    // Only the instance's trusted channel, never the workspace's own mail settings.
    expect(sendAuthEmail).toHaveBeenCalledWith("alice@example.com", "Please review: MSA", expect.any(String));
    expect(mail.send).not.toHaveBeenCalled();
    expect(emailProps<Record<string, unknown>>()).toEqual(expect.objectContaining({
      clientName: "Alice",
      senderName: "Acme Studio",
      signUrl: `http://localhost:3000/portal/sign/${"a".repeat(64)}`,
      expiresOn: "January 31, 2027",
    }));
  });

  test("reports a failed send", async () => {
    const { mail, service } = build(OVERRIDES);
    (mail as unknown as { sendAuthEmail: unknown }).sendAuthEmail = mock(() => Promise.reject(new Error("SMTP down")));

    expect(await service.sendSigningLinkEmail("doc-1", "user-1", "a".repeat(64), new Date())).toBe(false);
  });
});
