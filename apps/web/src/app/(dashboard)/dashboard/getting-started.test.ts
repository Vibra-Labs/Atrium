import { describe, expect, it } from "bun:test";
import type { GettingStarted } from "@atrium/shared";
import { checklistShowing, doneItems, newlyCompleted, parseSeen } from "./getting-started";

const progress = (over: Partial<GettingStarted> = {}): GettingStarted => ({
  project: false,
  client: false,
  shared: false,
  branding: false,
  newWorkspace: true,
  ...over,
});

describe("doneItems", () => {
  it("lists the done items in checklist order", () => {
    expect(doneItems(progress({ branding: true, project: true }))).toEqual(["project", "branding"]);
  });
});

describe("newlyCompleted", () => {
  it("reports nothing on a first visit", () => {
    expect(newlyCompleted(progress({ project: true }), null)).toEqual([]);
  });

  it("reports items done since the last visit, once", () => {
    expect(newlyCompleted(progress({ project: true, client: true }), ["project"])).toEqual(["client"]);
    expect(newlyCompleted(progress({ project: true, client: true }), ["project", "client"])).toEqual([]);
  });
});

describe("parseSeen", () => {
  it("is null when nothing was stored or the data is unreadable", () => {
    expect(parseSeen(null)).toBeNull();
    expect(parseSeen("{oops")).toBeNull();
    expect(parseSeen('{"a":1}')).toBeNull();
  });

  it("keeps only known items", () => {
    expect(parseSeen('["project","nope","client"]')).toEqual(["project", "client"]);
  });
});

describe("checklistShowing", () => {
  const all = progress({ project: true, client: true, shared: true, branding: true });

  it("is showing while steps are left and it isn't hidden", () => {
    expect(checklistShowing(progress({ project: true }), [])).toBe(true);
  });

  it("isn't showing once dismissed or finished", () => {
    expect(checklistShowing(progress(), ["gettingStarted"])).toBe(false);
    expect(checklistShowing(all, [])).toBe(false);
  });

  it("isn't showing for workspaces older than the checklist", () => {
    expect(checklistShowing(progress({ newWorkspace: false }), [])).toBe(false);
  });

  it("isn't showing when either request failed", () => {
    expect(checklistShowing(null, [])).toBe(false);
    expect(checklistShowing(progress(), null)).toBe(false);
  });
});
