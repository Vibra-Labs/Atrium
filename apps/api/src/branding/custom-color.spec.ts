import { describe, expect, it } from "bun:test";
import { DEFAULT_BRANDING } from "@atrium/shared";
import { isCustomPrimaryColor } from "./custom-color";

describe("isCustomPrimaryColor", () => {
  it("treats no color and the default colors (any case) as not chosen", () => {
    expect(isCustomPrimaryColor(null)).toBe(false);
    expect(isCustomPrimaryColor(undefined)).toBe(false);
    expect(isCustomPrimaryColor(DEFAULT_BRANDING.primaryColor.toUpperCase())).toBe(false);
    expect(isCustomPrimaryColor("#2563EB")).toBe(false);
  });

  it("treats any other color as chosen", () => {
    expect(isCustomPrimaryColor("#ff5500")).toBe(true);
  });
});
