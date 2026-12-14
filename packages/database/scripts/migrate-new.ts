/**
 * Writes a new migration from the difference between prisma/migrations and
 * schema.prisma, without touching your dev database.
 *
 *   bun run db:migrate:new add_invoice_notes
 *
 * Prisma replays the existing migrations into a scratch "shadow" database
 * (<your db>_shadow on the same server, or SHADOW_DATABASE_URL), compares the
 * result with schema.prisma, and the SQL lands in
 * prisma/migrations/<timestamp>_<name>/migration.sql. The shadow database is
 * wiped on every run, so its name must end in _shadow.
 */
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { PrismaClient } from "@prisma/client";

const NAME_PATTERN: RegExp = /^[a-z0-9_]+$/;

export function parseMigrationName(raw: string | undefined): string {
  const name: string = (raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!name || !NAME_PATTERN.test(name)) {
    throw new Error("Give the migration a name: bun run db:migrate:new add_invoice_notes (letters, digits, _)");
  }
  return name;
}

export function migrationFolderName(now: Date, name: string): string {
  const stamp: string = now.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `${stamp}_${name}`;
}

function databaseName(url: URL): string {
  return decodeURIComponent(url.pathname.replace(/^\//, ""));
}

export function shadowUrlFor(databaseUrl: string | undefined, shadowOverride: string | undefined): string {
  let shadow: URL;
  if (shadowOverride) {
    shadow = new URL(shadowOverride);
  } else {
    if (!databaseUrl) throw new Error("DATABASE_URL is not set (and no SHADOW_DATABASE_URL).");
    shadow = new URL(databaseUrl);
    shadow.pathname = `/${databaseName(shadow)}_shadow`;
  }
  const name: string = databaseName(shadow);
  if (!name.endsWith("_shadow") || !NAME_PATTERN.test(name)) {
    throw new Error(`Refusing to use "${name}" as the shadow database: it is wiped on every run, so its name must end in _shadow.`);
  }
  return shadow.toString();
}

export function isEmptyMigration(sql: string): boolean {
  const trimmed: string = sql.trim();
  return trimmed === "" || trimmed === "-- This is an empty migration.";
}

export function hasDestructiveSql(sql: string): boolean {
  return /\bDROP\s+(COLUMN|TABLE|INDEX|TYPE|SCHEMA)\b/i.test(sql);
}

/** Creates the shadow database on its server if it doesn't exist yet. */
async function ensureDatabase(serverUrl: string, name: string): Promise<void> {
  const prisma: PrismaClient = new PrismaClient({ datasourceUrl: serverUrl });
  try {
    const rows: { exists: boolean }[] =
      await prisma.$queryRaw`SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = ${name}) AS "exists"`;
    if (!rows[0]?.exists) {
      // Name is checked against NAME_PATTERN in shadowUrlFor, so quoting it is safe.
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
      console.log(`Created shadow database ${name}.`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  const name: string = parseMigrationName(process.argv[2]);
  const shadowUrl: string = shadowUrlFor(process.env.DATABASE_URL, process.env.SHADOW_DATABASE_URL);
  const shadow: URL = new URL(shadowUrl);
  const server: URL = new URL(shadowUrl);
  server.pathname = "/postgres";
  await ensureDatabase(server.toString(), databaseName(shadow));

  const diff = Bun.spawnSync(
    [
      "bunx", "prisma", "migrate", "diff",
      "--from-migrations", "prisma/migrations",
      "--to-schema-datamodel", "prisma/schema.prisma",
      "--shadow-database-url", shadowUrl,
      "--script",
    ],
    { stdout: "pipe", stderr: "inherit" },
  );
  if (diff.exitCode !== 0) throw new Error("prisma migrate diff failed (see above).");
  const sql: string = diff.stdout.toString();

  if (isEmptyMigration(sql)) {
    console.log("schema.prisma already matches the migrations. Nothing to write.");
    return;
  }

  const folder: string = join("prisma", "migrations", migrationFolderName(new Date(), name));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "migration.sql"), sql);
  console.log(`Wrote packages/database/${folder}/migration.sql. Review it, add any data backfill, then commit it.`);
  if (hasDestructiveSql(sql)) {
    console.warn("WARNING: this migration drops something. Every install loses that data when it upgrades.");
  }
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
