import { describe, expect, it } from "bun:test";
import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { plainToInstance } from "class-transformer";
import { validateSync, type ValidationError } from "class-validator";
import { RolesGuard } from "../common";
import { SidebarMenuController, UpdateSidebarMenuDto } from "./sidebar-menu.controller";

function may(role: string, method: "get" | "update"): boolean {
  const context = {
    getHandler: () => SidebarMenuController.prototype[method],
    getClass: () => SidebarMenuController,
    switchToHttp: () => ({ getRequest: () => ({ member: { role }, user: { id: "u-1" }, organization: { id: "org-1" } }) }),
  } as unknown as ExecutionContext;
  try {
    return new RolesGuard(new Reflector()).canActivate(context);
  } catch (err) {
    if (err instanceof ForbiddenException) return false;
    throw err;
  }
}

function errorsFor(hidden: unknown): ValidationError[] {
  return validateSync(plainToInstance(UpdateSidebarMenuDto, { hidden }));
}

describe("SidebarMenuController", () => {
  it("lets only the owner change the menu", () => {
    expect(may("owner", "update")).toBe(true);
    expect(may("admin", "update")).toBe(false);
    expect(may("member", "update")).toBe(false);
  });

  it("lets staff read the menu, but not clients", () => {
    expect(may("owner", "get")).toBe(true);
    expect(may("admin", "get")).toBe(true);
    expect(may("member", "get")).toBe(false);
  });

  it("accepts the items that can be hidden, or none", () => {
    expect(errorsFor(["projects", "calendar", "contacts", "reports"])).toEqual([]);
    expect(errorsFor([])).toEqual([]);
  });

  it.each(["overview", "settings", "billing", ""])("refuses to hide %p", (key: string) => {
    expect(errorsFor([key])).toHaveLength(1);
  });

  it("refuses anything that isn't a list of names", () => {
    expect(errorsFor("reports")).toHaveLength(1);
    expect(errorsFor(undefined)).toHaveLength(1);
    expect(errorsFor([1])).toHaveLength(1);
  });
});
