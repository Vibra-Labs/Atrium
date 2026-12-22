import { describe, expect, it } from "bun:test";
import { createWorkspacePath, googleErrorMessage } from "./google-sign-in";

describe("googleErrorMessage", () => {
  it("has nothing to say without an error", () => {
    expect(googleErrorMessage(null)).toBeNull();
  });

  it("explains the cases a person can act on", () => {
    expect(googleErrorMessage("account_not_linked")).toContain("Sign in with your email");
    expect(googleErrorMessage("account_not_linked")).toContain("confirm it first");
    expect(googleErrorMessage("unable_to_create_user")).toContain("Signups are closed");
    expect(googleErrorMessage("SIGNUP_DISABLED")).toContain("Signups are closed");
  });

  it("falls back to a generic message", () => {
    expect(googleErrorMessage("state_mismatch")).toBe("Google sign-in didn't work. Please try again.");
  });
});

describe("createWorkspacePath", () => {
  it("carries ?next= to where a new account names its workspace", () => {
    expect(createWorkspacePath(null)).toBe("/create-workspace");
    expect(createWorkspacePath("/portal/projects/p1?tab=files")).toBe(
      "/create-workspace?next=%2Fportal%2Fprojects%2Fp1%3Ftab%3Dfiles",
    );
  });
});
