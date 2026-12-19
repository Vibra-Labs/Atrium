import { describe, expect, it } from "bun:test";
import { ValidationPipe, type BadRequestException } from "@nestjs/common";
import { SignupDto } from "./signup.dto";

// The same options as the global pipe in main.ts.
const pipe: ValidationPipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

const body = {
  name: "Ada",
  email: "ada@example.com",
  password: "Secret-pass1",
  orgName: "Ada Studio",
};

function validate(attribution: Record<string, unknown>): Promise<SignupDto> {
  return pipe.transform({ ...body, attribution }, { type: "body", metatype: SignupDto }) as Promise<SignupDto>;
}

describe("SignupDto attribution", () => {
  it("accepts the plan and referrer alongside the campaign params", async () => {
    const dto: SignupDto = await validate({
      utm_source: "reddit",
      plan: "pro",
      referrer: "https://atrium.vibralabs.co",
    });
    expect(dto.attribution).toMatchObject({ utm_source: "reddit", plan: "pro", referrer: "https://atrium.vibralabs.co" });
  });

  it("rejects keys outside the allowlist", async () => {
    const error: BadRequestException = await validate({ email: "x@y.com" }).then(
      () => {
        throw new Error("expected a validation error");
      },
      (err: BadRequestException) => err,
    );
    expect(error.getStatus()).toBe(400);
  });

  it("rejects an oversized referrer", async () => {
    await expect(validate({ referrer: `https://${"a".repeat(300)}.com` })).rejects.toThrow();
  });
});
