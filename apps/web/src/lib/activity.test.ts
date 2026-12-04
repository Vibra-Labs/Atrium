import { describe, expect, it } from "bun:test";
import { ACTIVITY_ACTIONS, type ActivityAction } from "@atrium/shared";
import { activityActionBadge, activityActionColors, activityActionLabel } from "./activity";

describe("activity wording", () => {
  it("words each known action for the timeline", () => {
    expect(activityActionLabel("voted")).toBe("voted on");
    expect(activityActionLabel("changed_answers")).toBe("changed their answers to");
  });

  it("shows an action it doesn't know as stored, rather than nothing", () => {
    expect(activityActionLabel("archived")).toBe("archived");
    expect(activityActionColors("archived")).toEqual({ bg: "#f3f4f6", text: "#374151" });
  });

  it("has colors for every action", () => {
    for (const action of Object.keys(ACTIVITY_ACTIONS) as ActivityAction[]) {
      expect(activityActionColors(action).bg).toMatch(/^#/);
    }
  });

  it("gives each action a short badge, never the stored key", () => {
    expect(activityActionBadge("changed_answers")).toBe("Edited");
    expect(activityActionBadge("version_uploaded")).toBe("New version");
    expect(activityActionBadge("archived")).toBe("archived");
  });
});
