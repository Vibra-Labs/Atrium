import { describe, expect, it, mock } from "bun:test";
import { emailProofRequired, needsEmailProof } from "./email-proof";
import type { EmailProofDeps } from "./email-proof";

type Channel = { organizationId?: string } | null;

function deps(user: { emailVerified: boolean } | null, channel: Channel | Error) {
  const d = {
    prisma: { user: { findUnique: mock((_args: unknown) => Promise.resolve(user)) } },
    mail: {
      authEmailChannel: mock((): Promise<Channel> =>
        channel instanceof Error ? Promise.reject(channel) : Promise.resolve(channel),
      ),
    },
  };
  return { d, typed: d as unknown as EmailProofDeps };
}

describe("emailProofRequired", () => {
  it("is on when the install has a trusted auth-email channel", async () => {
    expect(await emailProofRequired(deps(null, {}).typed.mail)).toBe(true);
    expect(await emailProofRequired(deps(null, { organizationId: "org-1" }).typed.mail)).toBe(true);
  });

  it("is off when there is none, since no confirmation email could ever arrive", async () => {
    expect(await emailProofRequired(deps(null, null).typed.mail)).toBe(false);
  });

  it("stays on when the channel can't be checked", async () => {
    expect(await emailProofRequired(deps(null, new Error("db down")).typed.mail)).toBe(true);
  });
});

describe("needsEmailProof", () => {
  it("never asks a confirmed user, without checking email", async () => {
    const { d, typed } = deps({ emailVerified: true }, {});
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
    expect(d.mail.authEmailChannel).not.toHaveBeenCalled();
  });

  it("asks an unconfirmed user when the install has a trusted channel", async () => {
    const { typed } = deps({ emailVerified: false }, {});
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
  });

  it("asks nothing when there is no trusted channel", async () => {
    // e.g. several workspaces and no RESEND_API_KEY.
    const { typed } = deps({ emailVerified: false }, null);
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });

  it("asks an unconfirmed user when the channel can't be checked", async () => {
    const { typed } = deps({ emailVerified: false }, new Error("db down"));
    expect(await needsEmailProof(typed, "u-1")).toBe(true);
  });

  it("asks nothing about an unknown user", async () => {
    const { typed } = deps(null, {});
    expect(await needsEmailProof(typed, "u-1")).toBe(false);
  });
});
