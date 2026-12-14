import { describe, expect, it, mock } from "bun:test";
import { symmetricEncrypt } from "better-auth/crypto";
import type { SecretConfig } from "better-auth/crypto";
import { countRecoveryCodes } from "./recovery-codes";

const OLD: string = "o".repeat(40);
const NEW: string = "n".repeat(40);

function prismaWith(backupCodes: string | null) {
  return {
    twoFactor: { findUnique: mock((_args: unknown) => Promise.resolve(backupCodes === null ? null : { backupCodes })) },
  };
}

describe("countRecoveryCodes", () => {
  it("reads codes encrypted with a plain secret", async () => {
    const data: string = await symmetricEncrypt({ key: OLD, data: JSON.stringify(["a", "b", "c"]) });
    expect(await countRecoveryCodes(prismaWith(data) as never, OLD, "u-1")).toBe(3);
  });

  it("reads codes encrypted before a rotation, with the secret config Better Auth uses", async () => {
    // Encrypted while version 1 was current, read after version 2 took over (BETTER_AUTH_SECRETS="2:new,1:old").
    const before: SecretConfig = { keys: new Map([[1, OLD]]), currentVersion: 1, legacySecret: undefined };
    const after: SecretConfig = { keys: new Map([[2, NEW], [1, OLD]]), currentVersion: 2, legacySecret: undefined };
    const data: string = await symmetricEncrypt({ key: before, data: JSON.stringify(["a", "b"]) });
    expect(await countRecoveryCodes(prismaWith(data) as never, after, "u-1")).toBe(2);
  });

  it("is null without 2FA", async () => {
    expect(await countRecoveryCodes(prismaWith(null) as never, OLD, "u-1")).toBeNull();
  });
});
