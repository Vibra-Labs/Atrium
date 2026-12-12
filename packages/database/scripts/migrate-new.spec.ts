import { describe, expect, test } from "bun:test";
import { hasDestructiveSql, isEmptyMigration, migrationFolderName, parseMigrationName, shadowUrlFor } from "./migrate-new";

describe("parseMigrationName", () => {
  test("accepts lowercase words and underscores", () => {
    expect(parseMigrationName("add_invoice_notes")).toBe("add_invoice_notes");
  });

  test("normalises spaces, dashes and case", () => {
    expect(parseMigrationName("Add invoice-notes")).toBe("add_invoice_notes");
  });

  test("rejects a missing or unusable name", () => {
    expect(() => parseMigrationName(undefined)).toThrow();
    expect(() => parseMigrationName("")).toThrow();
    expect(() => parseMigrationName("../etc")).toThrow();
  });
});

describe("migrationFolderName", () => {
  test("prefixes a UTC timestamp like prisma migrate dev", () => {
    expect(migrationFolderName(new Date(Date.UTC(2026, 11, 11, 14, 30, 5)), "add_notes")).toBe(
      "20261211143005_add_notes",
    );
  });
});

describe("shadowUrlFor", () => {
  test("uses a sibling database named <db>_shadow on the same server", () => {
    expect(shadowUrlFor("postgresql://atrium:atrium@localhost:5432/atrium", undefined)).toBe(
      "postgresql://atrium:atrium@localhost:5432/atrium_shadow",
    );
  });

  test("keeps query parameters", () => {
    expect(shadowUrlFor("postgresql://u:p@db:5432/app?schema=public", undefined)).toBe(
      "postgresql://u:p@db:5432/app_shadow?schema=public",
    );
  });

  test("prefers SHADOW_DATABASE_URL when set", () => {
    expect(shadowUrlFor("postgresql://u:p@db/app", "postgresql://u:p@other/scratch_shadow")).toBe(
      "postgresql://u:p@other/scratch_shadow",
    );
  });

  test("refuses a shadow database whose name doesn't end in _shadow, since it gets wiped", () => {
    expect(() => shadowUrlFor("postgresql://u:p@db/app", "postgresql://u:p@db/app")).toThrow();
  });

  test("refuses when there is no database URL to derive from", () => {
    expect(() => shadowUrlFor(undefined, undefined)).toThrow();
  });
});

describe("isEmptyMigration", () => {
  test("treats Prisma's empty-migration output as no change", () => {
    expect(isEmptyMigration("-- This is an empty migration.\n")).toBe(true);
    expect(isEmptyMigration("  \n")).toBe(true);
    expect(isEmptyMigration('ALTER TABLE "invoice" ADD COLUMN "notes" TEXT;')).toBe(false);
  });
});

describe("hasDestructiveSql", () => {
  test("flags drops", () => {
    expect(hasDestructiveSql('ALTER TABLE "task" DROP COLUMN "completed";')).toBe(true);
    expect(hasDestructiveSql('DROP TABLE "help_article";')).toBe(true);
    expect(hasDestructiveSql('ALTER TABLE "invoice" ADD COLUMN "notes" TEXT;')).toBe(false);
  });
});
