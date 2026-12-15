import { describe, expect, it } from "bun:test";
import { withoutFrom } from "./email-click";

describe("withoutFrom", () => {
  it("drops only the from tag", () => {
    expect(withoutFrom("https://a.test/dashboard/contacts?from=invite_nudge_email&tab=companies#x")).toBe(
      "/dashboard/contacts?tab=companies#x",
    );
    expect(withoutFrom("https://a.test/dashboard?from=invite_nudge_email")).toBe("/dashboard");
  });
});
