import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import { readVerifyEmailToken } from "./verify-email-token";

const SECRET: string = "s".repeat(32);
const NOW: number = 1_800_000_000;

function sign(payload: object, secret: string = SECRET, header: object = { alg: "HS256" }): string {
  const encode = (part: object): string => Buffer.from(JSON.stringify(part)).toString("base64url");
  const unsigned = `${encode(header)}.${encode(payload)}`;
  return `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

describe("readVerifyEmailToken", () => {
  it("reads the address and user of a valid token", () => {
    const token: string = sign({ email: "jane@acme.com", userId: "u-1", iat: NOW, exp: NOW + 60 });
    expect(readVerifyEmailToken(token, SECRET, NOW)).toEqual({ email: "jane@acme.com", userId: "u-1" });
  });

  it("accepts a token without a user id (older links)", () => {
    const token: string = sign({ email: "jane@acme.com", exp: NOW + 60 });
    expect(readVerifyEmailToken(token, SECRET, NOW)).toEqual({ email: "jane@acme.com", userId: null });
  });

  it("refuses a token signed with another secret, expired, or tampered with", () => {
    expect(readVerifyEmailToken(sign({ email: "a@b.c", exp: NOW + 60 }, "x".repeat(32)), SECRET, NOW)).toBeNull();
    expect(readVerifyEmailToken(sign({ email: "a@b.c", exp: NOW - 1 }), SECRET, NOW)).toBeNull();
    const [h, , s] = sign({ email: "a@b.c", exp: NOW + 60 }).split(".");
    const forged: string = Buffer.from(JSON.stringify({ email: "victim@b.c", exp: NOW + 60 })).toString("base64url");
    expect(readVerifyEmailToken(`${h}.${forged}.${s}`, SECRET, NOW)).toBeNull();
  });

  it("ignores change-email tokens and junk", () => {
    expect(readVerifyEmailToken(sign({ email: "a@b.c", updateTo: "n@b.c", exp: NOW + 60 }), SECRET, NOW)).toBeNull();
    expect(readVerifyEmailToken(sign({ email: "a@b.c", exp: NOW + 60 }, SECRET, { alg: "none" }), SECRET, NOW)).toBeNull();
    expect(readVerifyEmailToken("not.a.jwt", SECRET, NOW)).toBeNull();
    expect(readVerifyEmailToken("nope", SECRET, NOW)).toBeNull();
    expect(readVerifyEmailToken(undefined, SECRET, NOW)).toBeNull();
  });
});
