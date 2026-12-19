import { describe, expect, it, mock } from "bun:test";
import { fakeEmailRenderer } from "../common/testing/fake-email-renderer";
import { InviteNudgeTask } from "./invite-nudge.task";

const NOW = new Date("2026-12-14T15:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface OwnerRow {
  id: string;
  organizationId: string;
  user: { email: string };
  organization: { name: string };
}

function owner(overrides: Partial<OwnerRow> = {}): OwnerRow {
  return {
    id: "m1",
    organizationId: "org1",
    user: { email: "owner@acme.test" },
    organization: { name: "Acme Studio" },
    ...overrides,
  };
}

function build(opts: { owners?: OwnerRow[]; claimCount?: number; sent?: boolean; sendThrows?: boolean } = {}) {
  const prisma = {
    member: {
      findMany: mock((_args: unknown) => Promise.resolve(opts.owners ?? [owner()])),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
    },
  };
  const mail = {
    send: mock((_to: string, _subject: string, _html: string) =>
      opts.sendThrows ? Promise.reject(new Error("smtp down")) : Promise.resolve({ sent: opts.sent ?? true, viaOrgConfig: false }),
    ),
  };
  const config = { get: (k: string, fallback?: string) => (k === "WEB_URL" ? "https://app.atrium.test" : fallback) };
  const task = new InviteNudgeTask(prisma as never, mail as never, config as never, fakeEmailRenderer());
  const logger = { error: mock((..._args: unknown[]) => {}), warn: mock(() => {}), log: mock(() => {}) };
  (task as unknown as { logger: typeof logger }).logger = logger;
  return { task, prisma, mail, logger };
}

type Where = Record<string, unknown> & { organization: Record<string, unknown> };

function selection(prisma: ReturnType<typeof build>["prisma"]): Where {
  return (prisma.member.findMany.mock.calls[0][0] as { where: Where }).where;
}

describe("InviteNudgeTask", () => {
  it("selects owners of workspaces 2 to 4 days old that have not had the email", async () => {
    const { task, prisma } = build();
    await task.sendNudges(NOW);
    const where = selection(prisma);
    expect(where.role).toBe("owner");
    expect(where.inviteNudgeSentAt).toBeNull();
    expect(where.organization.createdAt).toEqual({
      lte: new Date(NOW.getTime() - 2 * DAY_MS),
      gt: new Date(NOW.getTime() - 4 * DAY_MS),
    });
  });

  it("leaves out workspaces that invited a client or have one", async () => {
    const { task, prisma } = build();
    await task.sendNudges(NOW);
    expect(selection(prisma).organization.NOT).toEqual({
      OR: [{ invitations: { some: { OR: [{ role: "member" }, { role: null }] } } }, { members: { some: { role: "member" } } }],
    });
  });

  it("leaves out owners who switched off Atrium's emails or had them paused", async () => {
    const { task, prisma } = build();
    await task.sendNudges(NOW);
    const where = selection(prisma);
    expect(where.OR).toEqual([{ weeklyUpdateReminders: true }, { mondayDigest: true }]);
    expect(where.scheduledEmailsPausedAt).toBeNull();
  });

  it("claims the owner before sending, and links to Contacts to invite", async () => {
    const { task, prisma, mail } = build();
    await task.sendNudges(NOW);
    expect(prisma.member.updateMany).toHaveBeenCalledWith({
      where: { id: "m1", inviteNudgeSentAt: null },
      data: { inviteNudgeSentAt: NOW },
    });
    expect(mail.send).toHaveBeenCalledTimes(1);
    const [to, subject, html] = mail.send.mock.calls[0];
    expect(to).toBe("owner@acme.test");
    expect(subject).toBe("Invite your first client to Acme Studio");
    expect(html).toContain("Acme Studio");
    expect(html).toContain("https://app.atrium.test/dashboard/contacts?from=invite_nudge_email");
  });

  it("never sends twice: an owner another run already claimed is skipped", async () => {
    const { task, mail } = build({ claimCount: 0 });
    await task.sendNudges(NOW);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it("sends nothing when no owner is due", async () => {
    const { task, prisma, mail } = build({ owners: [] });
    await task.sendNudges(NOW);
    expect(prisma.member.updateMany).not.toHaveBeenCalled();
    expect(mail.send).not.toHaveBeenCalled();
  });

  it("keeps going when one send fails, and keeps that owner's claim", async () => {
    const { task, mail, logger } = build({
      owners: [owner(), owner({ id: "m2", user: { email: "b@b.test" } })],
      sendThrows: true,
    });
    await task.sendNudges(NOW);
    expect(mail.send).toHaveBeenCalledTimes(2);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it("run() logs instead of throwing when the query fails", async () => {
    const { task, prisma, logger } = build();
    prisma.member.findMany.mockImplementation(() => Promise.reject(new Error("db down")));
    await task.run();
    expect(logger.error).toHaveBeenCalled();
  });
});
