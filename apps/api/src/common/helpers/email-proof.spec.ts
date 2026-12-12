import { describe, expect, it, mock } from "bun:test";
import { needsEmailProof } from "./email-proof";
import type { EmailProofDeps } from "./email-proof";

interface Setup {
  user?: { email: string; emailVerified: boolean } | null;
  memberOrgs?: string[];
  invitedOrgs?: string[];
  /** Which organizations can send mail; "server" stands for the server's own provider (no organization). */
  canSendFor?: string[];
}

function deps(setup: Setup) {
  const user = setup.user === undefined ? { email: "jane@acme.com", emailVerified: false } : setup.user;
  const canSendFor: string[] = setup.canSendFor ?? [];
  const d = {
    prisma: {
      user: { findUnique: mock((_args: unknown) => Promise.resolve(user)) },
      member: {
        findMany: mock((_args: unknown) =>
          Promise.resolve((setup.memberOrgs ?? []).map((organizationId: string) => ({ organizationId }))),
        ),
      },
      invitation: {
        findMany: mock((_args: unknown) =>
          Promise.resolve((setup.invitedOrgs ?? []).map((organizationId: string) => ({ organizationId }))),
        ),
      },
    },
    mail: {
      canSend: mock((organizationId?: string) => Promise.resolve(canSendFor.includes(organizationId ?? "server"))),
    },
  };
  return { d, typed: d as unknown as EmailProofDeps };
}

describe("needsEmailProof", () => {
  it("never asks a confirmed user, without checking email", async () => {
    const { d, typed } = deps({ user: { email: "jane@acme.com", emailVerified: true }, canSendFor: ["server"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
    expect(d.mail.canSend).not.toHaveBeenCalled();
  });

  it("asks an unconfirmed user when the server itself can send email", async () => {
    const { typed } = deps({ canSendFor: ["server"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
  });

  it("asks when any of the user's workspaces can send email, not only the newest", async () => {
    const { d, typed } = deps({ memberOrgs: ["org-new", "org-old"], canSendFor: ["org-old"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
    expect(d.prisma.member.findMany.mock.calls[0][0]).toEqual({
      where: { userId: "u-1" },
      select: { organizationId: true },
    });
  });

  it("asks an invitee with no workspace when the inviting workspace can send email", async () => {
    // The squatter case: no server key, only the workspace's own email settings.
    const { d, typed } = deps({ invitedOrgs: ["org-invite"], canSendFor: ["org-invite"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
    const [args] = d.prisma.invitation.findMany.mock.calls[0] as unknown as [
      { where: { email: unknown; status: string; expiresAt: { gt: Date } } },
    ];
    expect(args.where.email).toEqual({ equals: "jane@acme.com", mode: "insensitive" });
    expect(args.where.status).toBe("pending");
    expect(args.where.expiresAt.gt).toBeInstanceOf(Date);
  });

  it("asks nothing when no confirmation email could be sent from anywhere", async () => {
    const { typed } = deps({ memberOrgs: ["org-1"], invitedOrgs: ["org-2"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });

  it("asks nothing about an unknown user", async () => {
    const { typed } = deps({ user: null, canSendFor: ["server"] });
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });
});
