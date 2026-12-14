/**
 * One-time upgrade of a pre-migrations install, step 1 of 2. Run BEFORE the
 * `prisma db push` that brings the database to the current schema.
 *
 * Old releases kept data in columns the current schema no longer has, so
 * `db push` would have to drop them (and refuses to, because they hold data).
 * This copies what is still needed out of those columns into the
 * `atrium_legacy` schema, which Prisma does not manage, and drops them. After
 * the push, migrate-task-completed-to-status.ts and migrate-file-documents.ts
 * move the copies into their new homes and delete them.
 *
 * It also nulls dangling task user references, which the push would otherwise
 * fail on when it adds their foreign keys.
 *
 * Idempotent: once a column is gone there is nothing to stash.
 */
import { PrismaClient } from "@prisma/client";

interface LegacyColumns {
  table: string;
  stash: string;
  columns: string[];
  where: string;
}

const LEGACY: LegacyColumns[] = [
  // task.completed (boolean) became task.status
  { table: "task", stash: "task_completed", columns: ["completed"], where: `"completed" = true` },
  // Document metadata moved from file to the document table
  {
    table: "file",
    stash: "file_document",
    columns: ["documentType", "documentTitle", "documentStatus", "respondedAt", "respondedById", "respondReason"],
    where: `"documentType" IS NOT NULL`,
  },
];

const prisma = new PrismaClient();

async function existingColumns(table: string, columns: string[]): Promise<string[]> {
  const rows: { column_name: string }[] = await prisma.$queryRaw`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = ${table} AND column_name = ANY(${columns})
  `;
  return rows.map((r: { column_name: string }) => r.column_name);
}

async function main(): Promise<void> {
  for (const legacy of LEGACY) {
    const found: string[] = await existingColumns(legacy.table, legacy.columns);
    if (found.length === 0) continue;
    if (found.length !== legacy.columns.length) {
      throw new Error(`Unexpected partial legacy columns on ${legacy.table}: ${found.join(", ")}`);
    }

    const cols: string = legacy.columns.map((c: string) => `"${c}"`).join(", ");
    await prisma.$transaction([
      prisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS atrium_legacy`),
      prisma.$executeRawUnsafe(
        `CREATE TABLE atrium_legacy.${legacy.stash} AS SELECT id, ${cols} FROM "${legacy.table}" WHERE ${legacy.where}`,
      ),
      prisma.$executeRawUnsafe(
        `ALTER TABLE "${legacy.table}" ${legacy.columns.map((c: string) => `DROP COLUMN "${c}"`).join(", ")}`,
      ),
    ]);
    console.log(`Moved legacy ${legacy.table} columns (${legacy.columns.join(", ")}) to atrium_legacy.${legacy.stash}`);
  }

  // Task user references gain foreign keys; null the ones pointing at deleted users.
  for (const column of await existingColumns("task", ["requestedById", "assigneeId"])) {
    const nulled: number = await prisma.$executeRawUnsafe(
      `UPDATE task SET "${column}" = NULL WHERE "${column}" IS NOT NULL AND "${column}" NOT IN (SELECT id FROM "user")`,
    );
    if (nulled > 0) console.log(`Nulled ${nulled} dangling task.${column} reference(s).`);
  }
}

main()
  .catch((err) => {
    console.error("Could not stash legacy columns:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
