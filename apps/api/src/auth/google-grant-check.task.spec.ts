import { describe, expect, it, mock } from "bun:test";
import { GoogleGrantCheckTask } from "./google-grant-check.task";
import { SessionCache } from "./session-cache";
import type { GoogleGrantStatus } from "./google";

interface Row {
  id: string;
  userId: string;
  refreshToken: string;
}

function build(opts: { configured?: boolean; rows?: Row[]; statuses?: Record<string, GoogleGrantStatus>; undecryptable?: string[] } = {}) {
  const rows: Row[] = opts.rows ?? [];
  const prisma = {
    account: {
      findMany: mock((_args: unknown) => Promise.resolve(rows)),
      deleteMany: mock((_args: unknown) => Promise.resolve({ count: 1 })),
    },
    session: { deleteMany: mock((_args: unknown) => Promise.resolve({ count: 2 })) },
    $transaction: mock((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const config = {
    get: (key: string): string | undefined =>
      opts.configured === false ? undefined : ({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" } as Record<string, string>)[key],
  };
  const authService = {
    decryptProviderToken: mock(async (token: string): Promise<string> => {
      if (opts.undecryptable?.includes(token)) throw new Error("bad ciphertext");
      return `plain-${token}`;
    }),
  };
  const cache = new SessionCache();
  for (const row of rows) {
    cache.set(`tok-${row.userId}`, { user: { id: row.userId }, session: { id: `s-${row.userId}` }, expiresAt: Date.now() + 30_000 } as never);
  }
  const task = new GoogleGrantCheckTask(prisma as never, config as never, authService as never, cache);
  const checked: string[] = [];
  task.checkGrant = async (_credentials, refreshToken: string): Promise<GoogleGrantStatus> => {
    checked.push(refreshToken);
    return opts.statuses?.[refreshToken.replace("plain-", "")] ?? "active";
  };
  (task as unknown as { logger: Record<string, () => void> }).logger = { log: () => {}, warn: () => {}, error: () => {} };
  return { task, prisma, cache, checked, authService };
}

describe("GoogleGrantCheckTask", () => {
  it("does nothing when Google sign-in isn't configured", async () => {
    const { task, prisma } = build({ configured: false, rows: [{ id: "a1", userId: "u1", refreshToken: "enc1" }] });
    await task.checkGoogleGrants();
    expect(prisma.account.findMany).not.toHaveBeenCalled();
  });

  it("checks every stored Google grant with the decrypted token", async () => {
    const { task, prisma, checked } = build({ rows: [{ id: "a1", userId: "u1", refreshToken: "enc1" }] });
    await task.checkGoogleGrants();
    expect(prisma.account.findMany.mock.calls[0][0]).toMatchObject({ where: { providerId: "google", refreshToken: { not: null } } });
    expect(checked).toEqual(["plain-enc1"]);
  });

  it("signs out a user whose Google grant was revoked and removes the Google link", async () => {
    const { task, prisma, cache } = build({
      rows: [
        { id: "a1", userId: "u1", refreshToken: "enc1" },
        { id: "a2", userId: "u2", refreshToken: "enc2" },
      ],
      statuses: { enc1: "revoked" },
    });
    await task.checkGoogleGrants();
    expect(prisma.session.deleteMany.mock.calls).toEqual([[{ where: { userId: "u1" } }]]);
    expect(prisma.account.deleteMany.mock.calls).toEqual([[{ where: { id: "a1" } }]]);
    expect(cache.get("tok-u1")).toBeUndefined();
    expect(cache.get("tok-u2")).toBeDefined();
  });

  it("signs nobody out when Google's answer is unknown", async () => {
    const { task, prisma } = build({ rows: [{ id: "a1", userId: "u1", refreshToken: "enc1" }], statuses: { enc1: "unknown" } });
    await task.checkGoogleGrants();
    expect(prisma.session.deleteMany).not.toHaveBeenCalled();
    expect(prisma.account.deleteMany).not.toHaveBeenCalled();
  });

  it("keeps checking the rest when one token can't be decrypted", async () => {
    const { task, prisma, checked } = build({
      rows: [
        { id: "a1", userId: "u1", refreshToken: "enc1" },
        { id: "a2", userId: "u2", refreshToken: "enc2" },
      ],
      undecryptable: ["enc1"],
      statuses: { enc2: "revoked" },
    });
    await task.checkGoogleGrants();
    expect(checked).toEqual(["plain-enc2"]);
    expect(prisma.account.deleteMany.mock.calls).toEqual([[{ where: { id: "a2" } }]]);
  });
});
