import { describe, expect, it, mock } from "bun:test";
// Always mock the templates. Bun's module mocks are process-wide and file order differs on
// Linux, so without this the template is sometimes real and sometimes mocked (see CLAUDE.md).
import "../common/testing/mock-email";
import { fakeEmailRenderer } from "../common/testing/fake-email-renderer";
import { ScheduledEmailPauseTask } from "./scheduled-email-pause.task";

const NOW = new Date("2026-12-01T12:00:00Z");
const CUTOFF = new Date("2026-11-01T12:00:00Z");

const MEMBER = {
  id: "m1",
  organizationId: "org1",
  user: { email: "greg@mojoh.test" },
  organization: { name: "Mojoh" },
};

function build(opts: { claimCount?: number; sent?: boolean; members?: unknown[] } = {}) {
  const prisma = {
    member: {
      findMany: mock((_args: unknown) => Promise.resolve(opts.members ?? [MEMBER])),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: opts.claimCount ?? 1 })),
    },
  };
  const mail = { send: mock((..._args: unknown[]) => Promise.resolve({ sent: opts.sent ?? true, viaOrgConfig: false })) };
  const config = { get: (k: string, fallback?: string) => (k === "WEB_URL" ? "https://app.atrium.test" : fallback) };
  const task = new ScheduledEmailPauseTask(prisma as never, mail as never, config as never, fakeEmailRenderer());
  return { task, prisma, mail };
}

describe("ScheduledEmailPauseTask", () => {
  it("selects owners/admins who get an email and are quiet across every workspace, API key and MCP client", async () => {
    const { task, prisma } = build();
    await task.pauseInactive(NOW);
    const [args] = prisma.member.findMany.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args.where).toEqual({
      role: { in: ["owner", "admin"] },
      scheduledEmailsPausedAt: null,
      NOT: { user: { email: { endsWith: "@demo.invalid" } } },
      OR: [
        { mondayDigest: true, mondayDigestSentAt: { not: null } },
        { weeklyUpdateReminders: true, weeklyReminderSentAt: { not: null } },
      ],
      // The person, not just this membership, has been quiet: no visit to any workspace,
      // no API key use and no MCP token issued in 30 days. createdAt keeps new members safe.
      createdAt: { lt: CUTOFF },
      user: {
        members: { none: { lastSeenAt: { gte: CUTOFF } } },
        apiKeys: { none: { lastUsedAt: { gte: CUTOFF } } },
        oauthAccessTokens: { none: { createdAt: { gte: CUTOFF } } },
      },
    });
    expect(args.take).toBe(25);
  });

  it("claims, switches both emails off, then sends one notice", async () => {
    const { task, prisma, mail } = build();
    expect(await task.pauseInactive(NOW)).toBe(1);
    expect(prisma.member.updateMany).toHaveBeenCalledWith({
      where: { id: "m1", scheduledEmailsPausedAt: null },
      data: { mondayDigest: false, weeklyUpdateReminders: false, scheduledEmailsPausedAt: NOW },
    });
    expect(mail.send).toHaveBeenCalledTimes(1);
    const [to, subject, html, orgId] = mail.send.mock.calls[0] as unknown as [string, string, string, string];
    expect([to, subject, orgId]).toEqual(["greg@mojoh.test", "We've paused your Atrium weekly emails", "org1"]);
    expect(html).toContain("https://app.atrium.test/dashboard/settings/account#notifications");
    expect(html).toContain("Mojoh");
  });

  it("sends nothing when another instance already claimed the member", async () => {
    const { task, mail } = build({ claimCount: 0 });
    expect(await task.pauseInactive(NOW)).toBe(0);
    expect(mail.send).not.toHaveBeenCalled();
  });

  it("keeps the pause when the notice can't be sent", async () => {
    const { task, prisma } = build({ sent: false });
    expect(await task.pauseInactive(NOW)).toBe(1);
    expect(prisma.member.updateMany).toHaveBeenCalledTimes(1);
  });
});
