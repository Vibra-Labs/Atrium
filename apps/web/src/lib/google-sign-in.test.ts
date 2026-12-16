import { describe, expect, it } from "bun:test";
import { googleErrorMessage } from "./google-sign-in";

describe("googleErrorMessage", () => {
  it("has nothing to say without an error", () => {
    expect(googleErrorMessage(null)).toBeNull();
  });

  it("explains the cases a person can act on", () => {
    expect(googleErrorMessage("account_not_linked")).toContain("confirm it");
    expect(googleErrorMessage("unable_to_create_user")).toContain("Signups are closed");
    expect(googleErrorMessage("SIGNUP_DISABLED")).toContain("Signups are closed");
  });

  it("falls back to a generic message", () => {
    expect(googleErrorMessage("state_mismatch")).toBe("Google sign-in didn't work. Please try again.");
  });
});
