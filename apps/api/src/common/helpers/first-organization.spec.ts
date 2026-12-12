import { describe, expect, it, mock } from "bun:test";
import type { PrismaClient } from "@atrium/database";
import { firstOrganizationId } from "./first-organization";

describe("firstOrganizationId", () => {
  function prismaWith(row: { id: string } | null) {
    return { organization: { findFirst: mock((_args: unknown): Promise<unknown> => Promise.resolve(row)) } };
  }

  it("picks the earliest created workspace, ties broken by id", async () => {
    const prisma = prismaWith({ id: "org-1" });
    expect(await firstOrganizationId(prisma as unknown as Pick<PrismaClient, "organization">)).toBe("org-1");
    expect(prisma.organization.findFirst).toHaveBeenCalledWith({
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true },
    });
  });

  it("is null when there is no workspace", async () => {
    expect(await firstOrganizationId(prismaWith(null) as unknown as Pick<PrismaClient, "organization">)).toBeNull();
  });
});
