import { describe, expect, it, mock } from "bun:test";
// Always mock the templates. Bun's module mocks are process-wide and file order differs on
// Linux, so without this the template is sometimes real and sometimes mocked (see CLAUDE.md).
import "../common/testing/mock-email";
import { fakeEmailRenderer } from "../common/testing/fake-email-renderer";
import type { EmailRenderer } from "../mail/email-renderer";
import { ScheduledEmailPauseTask } from "./scheduled-email-pause.task";

const NOW: Date = new Date("2026-12-01T12:00:00Z");
const CUTOFF: Date = new Date("2026-11-01T12:00:00Z");

interface Membership {
  id: string;
  organizationId: string;
  mondayDigest: boolean;
  weeklyUpdateReminders: boolean;
  user: { email: string };
  organization: { name: string };
}

const MOJOH: Membership = {
  id: "m1",
  organizationId: "org1",
  mondayDigest: true,
  weeklyUpdateReminders: true,
  user: { email: "greg@mojoh.test" },
  organization: { name: "Mojoh" },
};

const ELIGIBLE: Record<string, unknown> = {
  role: { in: ["owner", "admin"] },
  scheduledEmailsPausedAt: null,
  NOT: { user: { email: { endsWith: "@demo.invalid", mode: "insensitive" } } },
  OR: [
    { mondayDigest: true, mondayDigestSentAt: { not: null } },
    { weeklyUpdateReminders: true, weeklyReminderSentAt: { not: null } },
  ],
  createdAt: { lt: CUTOFF },
  user: {
    members: { none: { lastSeenAt: { gte: CUTOFF } } },
    apiKeys: { none: { lastUsedAt: { gte: CUTOFF } } },
    oauthAccessTokens: { none: { createdAt: { gte: CUTOFF } } },
  },
};

function build(opts: { memberships?: Membership[]; claimCount?: number; sent?: boolean } = {}) {
  const memberships: Membership[] = opts.memberships ?? [MOJOH];
  const prisma = {
    member: {
      findMany: mock((args: { distinct?: string[] }) =>
        Promise.resolve(args.distinct ? [{ userId: "u1" }] : memberships),
      ),
      updateMany: mock((_args: unknown) => Promise.resolve({ count: opts.claimCount ?? memberships.length })),
    },
  };
  const mail = { send: mock((..._args: unknown[]) => Promise.resolve({ sent: opts.sent ?? true, viaOrgConfig: false })) };
  const config = { get: (k: string, fallback?: string) => (k === "WEB_URL" ? "https://app.atrium.test" : fallback) };
  const renderer: EmailRenderer = fakeEmailRenderer();
  const task: ScheduledEmailPauseTask = new ScheduledEmailPauseTask(prisma as never, mail as never, config as never, renderer);
  return { task, prisma, mail };
}

describe("ScheduledEmailPauseTask", () => {
  it("picks up to 25 people who get an email and are quiet across every workspace, API key and MCP client", async () => {
    const { task, prisma } = build();
    await task.pauseInactive(NOW);
    const [args] = prisma.member.findMany.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(args.where).toEqual(ELIGIBLE);
    expect(args.distinct).toEqual(["userId"]);
    expect(args.take).toBe(25);
  });

  it("re-checks eligibility when claiming, so a visit or opt-out since the read is respected", async () => {
    const { task, prisma } = build();
    await task.pauseInactive(NOW);
    expect(prisma.member.updateMany).toHaveBeenCalledWith({
      where: { ...ELIGIBLE, id: { in: ["m1"] } },
      data: { mondayDigest: false, weeklyUpdateReminders: false, scheduledEmailsPausedAt: NOW },
    });
  });

  it("pauses every workspace of the person and sends them one notice naming each", async () => {
    const acme: Membership = { ...MOJOH, id: "m2", organizationId: "org2", organization: { name: "Acme" } };
    const { task, mail } = build({ memberships: [MOJOH, acme] });
    expect(await task.pauseInactive(NOW)).toBe(2);
    expect(mail.send).toHaveBeenCalledTimes(1);
    const [to, subject, html, orgId] = mail.send.mock.calls[0] as unknown as [string, string, string, string];
    expect([to, subject, orgId]).toEqual(["greg@mojoh.test", "We've paused your Atrium weekly emails", "org1"]);
    expect(html).toContain("https://app.atrium.test/dashboard/settings/account#notifications");
    expect(html).toContain("Mojoh");
    expect(html).toContain("Acme");
  });

  it("names only the emails the person actually had on", async () => {
    const { task, mail } = build({ memberships: [{ ...MOJOH, mondayDigest: false }] });
    await task.pauseInactive(NOW);
    const html: string = (mail.send.mock.calls[0] as unknown as [string, string, string])[2];
    expect(html).toContain('"mondayDigest":false');
    expect(html).toContain('"weeklyReminders":true');
  });

  it("sends nothing when another instance already claimed them", async () => {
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
