import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { MAX_DOCUMENT_REMINDERS } from "@atrium/shared";
import { assertDisposableDatabase } from "./guard";
import { DocumentReminderTask } from "../../src/documents/document-reminder.task";
import { PrismaService } from "../../src/prisma/prisma.service";

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

let prisma: PrismaService;
let sent: string[];
let logged: string[];
const orgIds: string[] = [];
const userIds: string[] = [];
let projectId: string;
let docId: string;

function instance(): DocumentReminderTask {
  return new DocumentReminderTask(
    prisma,
    { notifyDocumentReminder: (id: string) => sent.push(id) } as never,
    { log: (id: string) => logged.push(id) } as never,
  );
}

const readDoc = () => prisma.document.findUniqueOrThrow({ where: { id: docId } });

beforeAll(async () => {
  assertDisposableDatabase();
  prisma = new PrismaService();
  await prisma.$connect();
});

beforeEach(async () => {
  sent = [];
  logged = [];
  const tag: string = crypto.randomUUID();
  const orgId = `org-${tag}`;
  const clientId = `client-${tag}`;
  orgIds.push(orgId);
  userIds.push(clientId);
  await prisma.organization.create({ data: { id: orgId, name: "Acme" } });
  await prisma.user.create({ data: { id: clientId, name: "Sam", email: `${tag}@acme.test` } });
  const project = await prisma.project.create({
    data: { name: "Site", organizationId: orgId, clients: { create: { userId: clientId } } },
  });
  projectId = project.id;
  const file = await prisma.file.create({
    data: {
      filename: "proposal.pdf",
      storageKey: tag,
      mimeType: "application/pdf",
      sizeBytes: 1,
      projectId,
      organizationId: orgId,
      uploadedById: clientId,
    },
  });
  const doc = await prisma.document.create({
    data: {
      type: "proposal",
      title: "Proposal",
      fileId: file.id,
      projectId,
      organizationId: orgId,
      uploadedById: clientId,
      status: "pending",
      sentAt: daysAgo(30),
      reminderEnabled: true,
      reminderIntervalDays: 3,
    },
  });
  docId = doc.id;
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.$disconnect();
});

describe("DocumentReminderTask", () => {
  it("sends one reminder when several instances run at the same moment", async () => {
    await Promise.all([instance(), instance(), instance()].map((task) => task.sendReminders()));
    expect(sent.filter((id) => id === docId)).toHaveLength(1);
    expect(logged.filter((id) => id === docId)).toHaveLength(1);
    expect((await readDoc()).reminderCount).toBe(1);
  });

  it("stops after the maximum number of reminders", async () => {
    for (let i = 0; i < MAX_DOCUMENT_REMINDERS + 2; i++) {
      await instance().sendReminders();
      await prisma.document.update({ where: { id: docId }, data: { lastReminderAt: daysAgo(4) } });
    }
    expect(sent.filter((id) => id === docId)).toHaveLength(MAX_DOCUMENT_REMINDERS);
  });

  it("does not use up reminders while the project has no client", async () => {
    await prisma.projectClient.deleteMany({ where: { projectId } });
    await instance().sendReminders();
    expect(sent).not.toContain(docId);
    expect(logged).not.toContain(docId);
    expect((await readDoc()).reminderCount).toBe(0);
  });
});
