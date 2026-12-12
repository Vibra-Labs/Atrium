import { describe, expect, it, mock } from "bun:test";
import { needsEmailProof } from "./email-proof";
import type { EmailProofDeps } from "./email-proof";

function deps(user: { email: string; emailVerified: boolean } | null, canSendAuthEmail: boolean) {
  const d = {
    prisma: { user: { findUnique: mock((_args: unknown) => Promise.resolve(user)) } },
    mail: { canSendAuthEmail: mock((_to: string, _userId?: string) => Promise.resolve(canSendAuthEmail)) },
  };
  return { d, typed: d as unknown as EmailProofDeps };
}

describe("needsEmailProof", () => {
  it("never asks a confirmed user, without checking email", async () => {
    const { d, typed } = deps({ email: "jane@acme.com", emailVerified: true }, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
    expect(d.mail.canSendAuthEmail).not.toHaveBeenCalled();
  });

  it("asks an unconfirmed user when a confirmation email can be delivered to them", async () => {
    const { d, typed } = deps({ email: "jane@acme.com", emailVerified: false }, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
    expect(d.mail.canSendAuthEmail).toHaveBeenCalledWith("jane@acme.com", "u-1");
  });

  it("asks nothing when no confirmation email may be delivered to them", async () => {
    // e.g. no server provider and the user is tied to two workspaces.
    const { typed } = deps({ email: "jane@acme.com", emailVerified: false }, false);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });

  it("asks nothing about an unknown user", async () => {
    const { typed } = deps(null, true);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });
});
