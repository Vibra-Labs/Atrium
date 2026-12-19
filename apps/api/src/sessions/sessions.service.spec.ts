import { describe, expect, it, mock } from "bun:test";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { SessionsService, describeDevice } from "./sessions.service";
import type { PrismaService } from "../prisma/prisma.service";
import { SessionCache } from "../auth/session-cache";
import type { CachedSession } from "../auth/session-cache";

interface Row {
  id: string;
  token: string;
  userId: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

const now: Date = new Date("2026-12-16T12:00:00Z");
const later: Date = new Date("2027-01-15T12:00:00Z");
const MAC_CHROME: string =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPHONE_SAFARI: string =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

function row(id: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    token: `tok-${id}`,
    userId: "u-1",
    userAgent: MAC_CHROME,
    ipAddress: "203.0.113.7",
    createdAt: now,
    updatedAt: now,
    expiresAt: later,
    ...extra,
  };
}

/** The middleware caches by the raw cookie, which Better Auth signs: `<token>.<signature>`. */
function signed(id: string): string {
  return `tok-${id}.c2lnbmF0dXJl`;
}

function harness(rows: Row[]) {
  const prisma = {
    session: {
      findMany: mock((args: { where: { userId: string; id?: { not: string } } }) =>
        Promise.resolve(
          rows.filter((r) => r.userId === args.where.userId && (!args.where.id || r.id !== args.where.id.not)),
        ),
      ),
      findFirst: mock((args: { where: { id: string; userId: string } }) =>
        Promise.resolve(rows.find((r) => r.id === args.where.id && r.userId === args.where.userId) ?? null),
      ),
      deleteMany: mock((args: { where: { id: { in: string[] } } }) =>
        Promise.resolve({ count: args.where.id.in.length }),
      ),
    },
  };
  const cache: SessionCache = new SessionCache();
  for (const r of rows) {
    cache.set(signed(r.id), {
      user: { id: r.userId },
      session: { id: r.id },
      expiresAt: Date.now() + 30_000,
    } as unknown as CachedSession);
  }
  const service: SessionsService = new SessionsService(prisma as unknown as PrismaService, cache);
  return { service, prisma, cache };
}

describe("describeDevice", () => {
  it("names the browser and operating system", () => {
    expect(describeDevice(MAC_CHROME)).toBe("Chrome on macOS");
    expect(describeDevice(IPHONE_SAFARI)).toBe("Safari on iPhone");
    expect(
      describeDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"),
    ).toBe("Edge on Windows");
    expect(describeDevice("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Linux");
  });

  it("falls back for unknown or missing agents", () => {
    expect(describeDevice(null)).toBe("Unknown device");
    expect(describeDevice("curl/8.4.0")).toBe("Unknown browser");
  });
});

describe("SessionsService", () => {
  it("lists the user's sessions, most recent first, marking the current one, without tokens", async () => {
    const { service } = harness([row("s-1"), row("s-2", { userAgent: IPHONE_SAFARI }), row("s-9", { userId: "u-2" })]);
    const list = await service.list("u-1", "s-2", now);
    expect(list.map((s) => s.id)).toEqual(["s-1", "s-2"]);
    expect(list.find((s) => s.id === "s-2")).toMatchObject({ current: true, device: "Safari on iPhone", ipAddress: "203.0.113.7" });
    expect(JSON.stringify(list)).not.toContain("tok-");
  });

  it("revokes another of the user's sessions and drops it from the cache at once", async () => {
    const { service, prisma, cache } = harness([row("s-1"), row("s-2")]);
    await service.revoke("u-1", "s-1", "s-2");
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["s-1"] }, userId: "u-1" } });
    expect(cache.get(signed("s-1"))).toBeUndefined();
    expect(cache.get(signed("s-2"))).toBeDefined();
  });

  it("won't revoke another user's session or the current one", async () => {
    const { service } = harness([row("s-1"), row("s-9", { userId: "u-2" })]);
    await expect(service.revoke("u-1", "s-9", "s-1")).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.revoke("u-1", "s-1", "s-1")).rejects.toBeInstanceOf(BadRequestException);
  });

  it("signs out every other session and keeps this one", async () => {
    const { service, prisma, cache } = harness([row("s-1"), row("s-2"), row("s-3")]);
    expect(await service.revokeOthers("u-1", "s-2")).toEqual({ revoked: 2 });
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["s-1", "s-3"] }, userId: "u-1" } });
    expect(cache.get(signed("s-1"))).toBeUndefined();
    expect(cache.get(signed("s-3"))).toBeUndefined();
    expect(cache.get(signed("s-2"))).toBeDefined();
  });
});
