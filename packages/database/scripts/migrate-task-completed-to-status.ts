/**
 * One-time upgrade of a pre-migrations install, step 2 of 2 (tasks). Run AFTER
 * stash-legacy-columns.ts and the `prisma db push` that follows it.
 *
 * Old schema: `task.completed BOOLEAN`. New schema: `task.status` with values
 * `open` | `in_progress` | `done` | `cancelled`. stash-legacy-columns.ts saved
 * the ids of completed tasks in `atrium_legacy.task_completed`; this marks
 * them done and deletes the stash, so it runs at most once.
 *
 * Usage: DATABASE_URL="..." bun run packages/database/scripts/migrate-task-completed-to-status.ts
 */
import { PrismaClient } from "@prisma/client";

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const rows: { exists: boolean }[] = await prisma.$queryRawUnsafe(
      "SELECT to_regclass('atrium_legacy.task_completed') IS NOT NULL AS exists",
    );
    if (!rows[0]?.exists) return;

    const [updated] = await prisma.$transaction([
      prisma.$executeRawUnsafe(`
        UPDATE task SET status = 'done'
        FROM atrium_legacy.task_completed legacy
        WHERE task.id = legacy.id AND task.status = 'open'
      `),
      prisma.$executeRawUnsafe("DROP TABLE atrium_legacy.task_completed"),
    ]);
    console.log(`Marked ${updated} completed task(s) as done.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
