import { describe, expect, it } from "bun:test";
import { passwordError, passwordHint } from "./password-rules";

describe("passwordError", () => {
  it("names the first rule a password breaks", () => {
    expect(passwordError("Ab1!")).toContain("at least 8 characters");
    expect(passwordError("abcdef1!")).toContain("uppercase");
    expect(passwordError("ABCDEF1!")).toContain("lowercase");
    expect(passwordError("Abcdefg!")).toContain("number");
    expect(passwordError("Abcdefg1")).toContain("special character");
  });

  it("accepts a password that meets them all", () => {
    expect(passwordError("Abcdef1!")).toBeNull();
  });
});

describe("passwordHint", () => {
  it("lists every rule, then only what's missing, then says it's good", () => {
    expect(passwordHint("")).toStartWith("At least 8 characters");
    expect(passwordHint("abcdefgh")).toBe("Still needs an uppercase letter, a number, a special character.");
    expect(passwordHint("Abcdef1!")).toContain("Good password");
  });
});
