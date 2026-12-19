import { describe, expect, test } from "bun:test";
import { signupsClosedMessage } from "./signups";

describe("signupsClosedMessage", () => {
  test("names the workspace on its own site", () => {
    expect(signupsClosedMessage("Acme Studio")).toBe(
      "Acme Studio isn't accepting new signups. If you already have an account, you can sign in.",
    );
  });

  test("names Atrium without branding", () => {
    expect(signupsClosedMessage(null)).toBe(
      "This Atrium instance isn't accepting new signups. If you already have an account, you can sign in.",
    );
  });
});
