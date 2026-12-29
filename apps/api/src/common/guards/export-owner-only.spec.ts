import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PATH_METADATA } from "@nestjs/common/constants";
import { ROLES_KEY } from "../decorators/roles.decorator";

/** Data exports are for owners only. A new `.../export` route must say so too. */

const SRC = join(__dirname, "..", "..");
const requireController = createRequire(__filename);

function exportRoutes(): Record<string, unknown> {
  const routes: Record<string, unknown> = {};
  const files = readdirSync(SRC, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".controller.ts"));
  for (const file of files) {
    const mod = requireController(join(SRC, file)) as Record<string, unknown>;
    for (const controller of Object.values(mod)) {
      if (typeof controller !== "function" || !Reflect.hasMetadata(PATH_METADATA, controller)) continue;
      const base: unknown = Reflect.getMetadata(PATH_METADATA, controller);
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler: unknown = Reflect.get(controller.prototype as object, name);
        if (name === "constructor" || typeof handler !== "function") continue;
        const path: unknown = Reflect.getMetadata(PATH_METADATA, handler);
        if (typeof path !== "string" || !/(^|\/)export$/.test(path)) continue;
        // Same precedence as RolesGuard: the handler's roles win over the class's.
        routes[`${String(base)}/${path}`] =
          Reflect.getMetadata(ROLES_KEY, handler) ?? Reflect.getMetadata(ROLES_KEY, controller);
      }
    }
  }
  return routes;
}

describe("data exports", () => {
  it("are limited to owners", () => {
    expect(exportRoutes()).toEqual({
      "contacts/export": ["owner"],
      "invoices/export": ["owner"],
      "projects/export": ["owner"],
      "reports/invoices/export": ["owner"],
      "tasks/project/:projectId/export": ["owner"],
      "time-entries/report/export": ["owner"],
    });
  });
});
