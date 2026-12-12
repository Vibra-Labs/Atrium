import { describe, expect, it, mock } from "bun:test";
import { revokeUnprovenAccess } from "./unproven-access";
import type { UnprovenAccessClient } from "./unproven-access";

describe("revokeUnprovenAccess", () => {
  it("removes the password and other sessions in one transaction, keeping the new session", async () => {
    const prisma = {
      account: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 1 })) },
      session: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 2 })) },
      $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
    };

    const revoked = await revokeUnprovenAccess(prisma as unknown as UnprovenAccessClient, "u-1", "new-token");

    expect(prisma.account.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", providerId: "credential" } });
    expect(prisma.session.deleteMany.mock.calls[0][0]).toEqual({ where: { userId: "u-1", token: { not: "new-token" } } });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(revoked).toEqual({ passwords: 1, sessions: 2 });
  });
});
