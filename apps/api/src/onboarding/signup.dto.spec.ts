import { describe, expect, it } from "bun:test";
import { ValidationPipe, type BadRequestException } from "@nestjs/common";
import { CreateWorkspaceDto, SignupDto } from "./signup.dto";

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

describe("SignupDto conversionId", () => {
  function validateBody(extra: Record<string, unknown>): Promise<SignupDto> {
    return pipe.transform({ ...body, ...extra }, { type: "body", metatype: SignupDto }) as Promise<SignupDto>;
  }

  it("accepts a UUID", async () => {
    const dto: SignupDto = await validateBody({ conversionId: "0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11" });
    expect(dto.conversionId).toBe("0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11");
  });

  // Only a random id may pass: anything else could carry personal data to Reddit.
  it("rejects anything that is not a UUID", async () => {
    await expect(validateBody({ conversionId: "ada@example.com" })).rejects.toThrow();
  });
});

describe("CreateWorkspaceDto conversionId", () => {
  function validateBody(conversionId: string): Promise<CreateWorkspaceDto> {
    return pipe.transform(
      { orgName: "Gee Studio", conversionId },
      { type: "body", metatype: CreateWorkspaceDto },
    ) as Promise<CreateWorkspaceDto>;
  }

  it("accepts a UUID", async () => {
    const dto: CreateWorkspaceDto = await validateBody("0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11");
    expect(dto.conversionId).toBe("0b6f1c1e-8a4e-4f2a-9d1e-6f0c2b7a9e11");
  });

  // Google's user data may not be used for ads, so an email must never pass.
  it("rejects anything that is not a UUID", async () => {
    await expect(validateBody("gee@example.com")).rejects.toThrow("Bad Request");
  });
});

describe("SignupDto interval", () => {
  function validateBody(interval: string): Promise<SignupDto> {
    return pipe.transform({ ...body, planSlug: "pro", interval }, { type: "body", metatype: SignupDto }) as Promise<SignupDto>;
  }

  it("accepts yearly", async () => {
    expect((await validateBody("year")).interval).toBe("year");
  });

  it("rejects an unknown interval", async () => {
    await expect(validateBody("weekly")).rejects.toThrow();
  });
});
