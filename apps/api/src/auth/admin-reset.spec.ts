import { describe, expect, it, mock } from "bun:test";
import { adminResetStillAllowed, isAdminResetLink, recordAdminReset, resetPasswordToken, tiedToOtherWorkspace } from "./admin-reset";
import type { AdminResetClient } from "./admin-reset";

interface Rows {
  member?: unknown;
  invitation?: unknown;
  marker?: unknown;
  reset?: unknown;
  user?: unknown;
}

function fakePrisma(rows: Rows) {
  return {
    member: { findFirst: mock((_args: unknown) => Promise.resolve(rows.member ?? null)) },
    invitation: { findFirst: mock((_args: unknown) => Promise.resolve(rows.invitation ?? null)) },
    verification: {
      create: mock((_args: unknown) => Promise.resolve({})),
      findFirst: mock((args: { where: { identifier: string } }) =>
        Promise.resolve(args.where.identifier.startsWith("admin-reset:") ? (rows.marker ?? null) : (rows.reset ?? null)),
      ),
    },
    user: { findUnique: mock((_args: unknown) => Promise.resolve(rows.user ?? null)) },
  };
}

const typed = (p: ReturnType<typeof fakePrisma>): AdminResetClient => p as unknown as AdminResetClient;
const user = { id: "u-1", email: "Jane@Acme.com" };

describe("tiedToOtherWorkspace", () => {
  it("is false for someone only in this workspace", async () => {
    const prisma = fakePrisma({});
    expect(await tiedToOtherWorkspace(typed(prisma), user, "org-1")).toBe(false);
    expect(prisma.member.findFirst.mock.calls[0][0]).toEqual({
      where: { userId: "u-1", organizationId: { not: "org-1" } },
      select: { id: true },
    });
    const [inviteArgs] = prisma.invitation.findFirst.mock.calls[0] as unknown as [
      { where: { email: unknown; organizationId: unknown; status: string; expiresAt: { gt: Date } } },
    ];
    expect(inviteArgs.where.email).toEqual({ equals: "Jane@Acme.com", mode: "insensitive" });
    expect(inviteArgs.where.organizationId).toEqual({ not: "org-1" });
    expect(inviteArgs.where.status).toBe("pending");
    expect(inviteArgs.where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it("is true for a member elsewhere", async () => {
    expect(await tiedToOtherWorkspace(typed(fakePrisma({ member: { id: "m-2" } })), user, "org-1")).toBe(true);
  });

  it("is true for an open invitation elsewhere", async () => {
    expect(await tiedToOtherWorkspace(typed(fakePrisma({ invitation: { id: "inv-2" } })), user, "org-1")).toBe(true);
  });
});

describe("admin reset markers", () => {
  it("records the issuing workspace against the token", async () => {
    const prisma = fakePrisma({});
    const expiresAt = new Date(Date.now() + 3_600_000);
    await recordAdminReset(prisma as never, "tok", "org-1", expiresAt);
    const [args] = prisma.verification.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }];
    expect(args.data).toMatchObject({ identifier: "admin-reset:tok", value: "org-1", expiresAt });
  });

  it("allows a token the person asked for themselves", async () => {
    const prisma = fakePrisma({ member: { id: "m-2" } });
    expect(await adminResetStillAllowed(typed(prisma), "tok")).toBe(true);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("allows an admin token while the person is still only in that workspace", async () => {
    const prisma = fakePrisma({ marker: { value: "org-1" }, reset: { value: "u-1" }, user });
    expect(await adminResetStillAllowed(typed(prisma), "tok")).toBe(true);
  });

  it("refuses an admin token once the person has joined another workspace", async () => {
    const prisma = fakePrisma({ marker: { value: "org-1" }, reset: { value: "u-1" }, user, member: { id: "m-2" } });
    expect(await adminResetStillAllowed(typed(prisma), "tok")).toBe(false);
    expect(prisma.member.findFirst.mock.calls[0][0]).toEqual({
      where: { userId: "u-1", organizationId: { not: "org-1" } },
      select: { id: true },
    });
  });

  it("refuses an admin token once the person is invited to another workspace", async () => {
    const prisma = fakePrisma({ marker: { value: "org-1" }, reset: { value: "u-1" }, user, invitation: { id: "inv-2" } });
    expect(await adminResetStillAllowed(typed(prisma), "tok")).toBe(false);
  });
});

describe("isAdminResetLink", () => {
  it("is true for a token an admin asked for, whether or not its marker has expired", async () => {
    const prisma = fakePrisma({ marker: { id: "v-1" } });
    expect(await isAdminResetLink(typed(prisma), "tok-1")).toBe(true);
    expect(prisma.verification.findFirst.mock.calls[0][0] as unknown).toEqual({
      where: { identifier: "admin-reset:tok-1" },
      select: { id: true },
    });
  });

  it("is false for a token the person asked for themselves", async () => {
    expect(await isAdminResetLink(typed(fakePrisma({})), "tok-1")).toBe(false);
  });
});

describe("resetPasswordToken", () => {
  it("picks the token the way Better Auth does: body first, query when the body's is empty", () => {
    expect(resetPasswordToken({ token: "body-tok" }, { token: "query-tok" })).toBe("body-tok");
    // `??` would keep the empty string and skip the admin-reset check for the query token.
    expect(resetPasswordToken({ token: "" }, { token: "query-tok" })).toBe("query-tok");
    expect(resetPasswordToken({}, { token: "query-tok" })).toBe("query-tok");
    expect(resetPasswordToken(undefined, { token: "query-tok" })).toBe("query-tok");
    expect(resetPasswordToken({ token: "" }, undefined)).toBeUndefined();
  });
});
