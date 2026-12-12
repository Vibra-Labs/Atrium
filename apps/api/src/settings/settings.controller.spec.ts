import { describe, expect, it } from "bun:test";
import { SettingsController } from "./settings.controller";

describe("SettingsController", () => {
  // Each verify does DNS lookups; the global 100/min is too loose for that.
  // @nestjs/throttler keys its metadata per named limiter: "THROTTLER:LIMIT" plus the name.
  it("limits custom-domain verification to 10 a minute", () => {
    const handler: unknown = SettingsController.prototype.verifyCustomDomain;
    expect(Reflect.getMetadata("THROTTLER:LIMITdefault", handler as object)).toBe(10);
    expect(Reflect.getMetadata("THROTTLER:TTLdefault", handler as object)).toBe(60000);
  });
});
