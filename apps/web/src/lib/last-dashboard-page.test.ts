import { describe, expect, it } from "bun:test";
import { backToAppHref, isSettingsPath } from "./last-dashboard-page";

const ORIGIN = "https://app.example.com";

describe("backToAppHref", () => {
  it("returns a dashboard page with its query", () => {
    expect(backToAppHref("/dashboard/projects/p1?tab=files", ORIGIN)).toBe("/dashboard/projects/p1?tab=files");
    expect(backToAppHref("/dashboard?x=1", ORIGIN)).toBe("/dashboard?x=1");
  });

  it("falls back to the overview for anything else", () => {
    const bad: (string | null)[] = [
      null,
      "",
      "/portal",
      "/dashboardx",
      "/dashboard/settings",
      "/dashboard/settings/team",
      "/dashboard/../portal",
      "//evil.example/dashboard",
      "/\\evil.example/dashboard",
      "https://evil.example/dashboard",
      "javascript:alert(1)",
    ];
    for (const value of bad) expect(backToAppHref(value, ORIGIN)).toBe("/dashboard");
  });
});

describe("isSettingsPath", () => {
  it("matches settings and its pages only", () => {
    expect(isSettingsPath("/dashboard/settings")).toBe(true);
    expect(isSettingsPath("/dashboard/settings/lists/labels")).toBe(true);
    expect(isSettingsPath("/dashboard/settings-old")).toBe(false);
    expect(isSettingsPath("/dashboard")).toBe(false);
  });
});
