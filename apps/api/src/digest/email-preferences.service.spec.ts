import { describe, expect, it, mock } from "bun:test";
import { EmailPreferencesService } from "./email-preferences.service";

function build() {
  const row = { weeklyUpdateReminders: true, mondayDigest: false, scheduledEmailsPausedAt: null };
  const prisma = {
    member: {
      findUniqueOrThrow: mock(() => Promise.resolve(row)),
      update: mock(({ data }: { data: Partial<typeof row> }) => Promise.resolve({ ...row, ...data })),
    },
  };
  return { service: new EmailPreferencesService(prisma as never), prisma };
}

const SELECT = { weeklyUpdateReminders: true, mondayDigest: true, scheduledEmailsPausedAt: true };

describe("EmailPreferencesService", () => {
  it("reads both switches and any automatic pause for the member", async () => {
    const { service, prisma } = build();
    expect(await service.get("m1")).toEqual({ weeklyUpdateReminders: true, mondayDigest: false, scheduledEmailsPausedAt: null });
    expect(prisma.member.findUniqueOrThrow).toHaveBeenCalledWith({ where: { id: "m1" }, select: SELECT });
  });

  it("updates only the switches that were sent", async () => {
    const { service, prisma } = build();
    expect(await service.update("m1", { mondayDigest: true })).toEqual({
      weeklyUpdateReminders: true,
      mondayDigest: true,
      scheduledEmailsPausedAt: null,
    });
    expect(prisma.member.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { mondayDigest: true, scheduledEmailsPausedAt: null },
      select: SELECT,
    });
  });

  it("turning a switch on clears an automatic pause", async () => {
    const { service, prisma } = build();
    await service.update("m1", { weeklyUpdateReminders: true });
    expect(prisma.member.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { weeklyUpdateReminders: true, scheduledEmailsPausedAt: null },
      select: SELECT,
    });
  });

  it("turning a switch off leaves the pause timestamp alone", async () => {
    const { service, prisma } = build();
    await service.update("m1", { weeklyUpdateReminders: false });
    expect(prisma.member.update).toHaveBeenCalledWith({
      where: { id: "m1" },
      data: { weeklyUpdateReminders: false },
      select: SELECT,
    });
  });
});
