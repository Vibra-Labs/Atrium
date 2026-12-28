import { describe, expect, it } from "bun:test";
import { workspaceWording } from "./workspace-wording";

describe("workspaceWording", () => {
  it("calls an organization a workspace in an error's message, and leaves its code alone", () => {
    const body: string = JSON.stringify({
      code: "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION",
      message: "User is already invited to this organization",
    });
    expect(JSON.parse(workspaceWording(body))).toEqual({
      code: "USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION",
      message: "User is already invited to this workspace",
    });
  });

  it("fixes the article, capitals and plurals", () => {
    const said = (message: string): string => (JSON.parse(workspaceWording(JSON.stringify({ message }))) as { message: string }).message;
    expect(said("You must be in an organization to create a role")).toBe("You must be in a workspace to create a role");
    expect(said("Organization not found")).toBe("Workspace not found");
    expect(said("You have reached the maximum number of organizations")).toBe("You have reached the maximum number of workspaces");
  });

  it.each(["", "not json", "null", "[]", '{"error":"organization"}', '{"message":5}'])("returns %p as it came", (body: string) => {
    expect(workspaceWording(body)).toBe(body);
  });
});
