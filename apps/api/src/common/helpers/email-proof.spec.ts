import { describe, expect, it, mock } from "bun:test";
import { needsEmailProof } from "./email-proof";
import type { EmailProofDeps } from "./email-proof";

function deps(user: { emailVerified: boolean } | null, member: { organizationId: string } | null, canSend: boolean) {
  const d = {
    prisma: {
      user: { findUnique: mock((_args: unknown) => Promise.resolve(user)) },
      member: { findFirst: mock((_args: unknown) => Promise.resolve(member)) },
    },
    mail: { canSend: mock((_organizationId?: string) => Promise.resolve(canSend)) },
  };
  return { d, typed: d as unknown as EmailProofDeps };
}

describe("needsEmailProof", () => {
  it("never asks a confirmed user, without checking email", async () => {
    const { d, typed } = deps({ emailVerified: true }, { organizationId: "org-1" }, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
    expect(d.mail.canSend).not.toHaveBeenCalled();
  });

  it("asks an unconfirmed user when their workspace can send email", async () => {
    const { d, typed } = deps({ emailVerified: false }, { organizationId: "org-1" }, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
    expect(d.mail.canSend).toHaveBeenCalledWith("org-1");
    expect(d.prisma.member.findFirst.mock.calls[0][0]).toEqual({
      where: { userId: "u-1" },
      orderBy: { createdAt: "desc" },
      select: { organizationId: true },
    });
  });

  it("falls back to the server's email when the user is in no workspace", async () => {
    const { d, typed } = deps({ emailVerified: false }, null, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
    expect(d.mail.canSend).toHaveBeenCalledWith(undefined);
  });

  it("asks nothing when no confirmation email could be sent", async () => {
    const { typed } = deps({ emailVerified: false }, { organizationId: "org-1" }, false);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });

  it("asks nothing about an unknown user", async () => {
    const { typed } = deps(null, null, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });
});
