import { afterEach, describe, expect, it } from "bun:test";
import { joinLabels, leavesPage, mayLeave, saveParts, setBackHandler, setLeaveGuard, watchBackButton } from "./unsaved-changes";
import type { UnsavedPart } from "./unsaved-changes";

function part(label: string, save: () => Promise<void>): UnsavedPart {
  return { label, save, discard: () => undefined };
}

describe("saveParts", () => {
  it("saves every part and reports no failures", async () => {
    const saved: string[] = [];
    const failed = await saveParts([
      part("name", async () => void saved.push("name")),
      part("timezone", async () => void saved.push("timezone")),
    ]);
    expect(saved).toEqual(["name", "timezone"]);
    expect(failed).toEqual([]);
  });

  it("still saves the others when one fails, and says which failed and why", async () => {
    const saved: string[] = [];
    const failed = await saveParts([
      part("name", async () => {
        throw new Error("Enter a company name");
      }),
      part("timezone", async () => void saved.push("timezone")),
    ]);
    expect(saved).toEqual(["timezone"]);
    expect(failed).toEqual([{ label: "name", message: "Enter a company name" }]);
  });
});

describe("joinLabels", () => {
  it("reads as a sentence", () => {
    expect(joinLabels(["name"])).toBe("name");
    expect(joinLabels(["name", "timezone"])).toBe("name and timezone");
    expect(joinLabels(["name", "timezone", "brand color"])).toBe("name, timezone and brand color");
  });
});

describe("leavesPage", () => {
  const here = "https://app.example.com/dashboard/settings/branding?x=1";

  it("is true for another page of the app", () => {
    expect(leavesPage("https://app.example.com/dashboard", here)).toBe(true);
    expect(leavesPage("/dashboard/settings/team", here)).toBe(true);
  });

  it("is false for this page and for other sites, which the browser itself warns about", () => {
    expect(leavesPage("/dashboard/settings/branding?x=1#logo", here)).toBe(false);
    expect(leavesPage("https://stripe.com/", here)).toBe(false);
    expect(leavesPage("mailto:a@example.com", here)).toBe(false);
  });
});

describe("mayLeave", () => {
  afterEach(() => setLeaveGuard(null));

  it("allows leaving when nothing is unsaved", async () => {
    expect(await mayLeave()).toBe(true);
  });

  it("asks the page that has unsaved changes", async () => {
    setLeaveGuard(async () => false);
    expect(await mayLeave()).toBe(false);
  });
});

describe("watchBackButton", () => {
  afterEach(() => setBackHandler(null));

  it("lets a page with unsaved changes stop the Back button before the router sees it", () => {
    const target: EventTarget = new EventTarget();
    let routed: number = 0;
    watchBackButton(target);
    target.addEventListener("popstate", () => routed++);

    target.dispatchEvent(new Event("popstate"));
    expect(routed).toBe(1);

    setBackHandler((e) => e.stopImmediatePropagation());
    target.dispatchEvent(new Event("popstate"));
    expect(routed).toBe(1);
  });
});
