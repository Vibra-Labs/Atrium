/**
 * Prints how the database's schema is managed, for the startup scripts:
 *
 *   fresh    no tables yet: `prisma migrate deploy` creates everything
 *   legacy   tables but no `_prisma_migrations`: an install from before Atrium
 *            used migrations, which needs the one-time upgrade first
 *   managed  `_prisma_migrations` exists: `prisma migrate deploy`
 *
 * Looks at the schema the connection uses (`?schema=`, default public).
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const rows: { tables: number; migrations: boolean }[] = await prisma.$queryRawUnsafe(`
    SELECT
      (SELECT count(*)::int FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_type = 'BASE TABLE') AS tables,
      to_regclass(quote_ident(current_schema()) || '._prisma_migrations') IS NOT NULL AS migrations
  `);
  const { tables, migrations } = rows[0];
  const state: string = migrations ? "managed" : tables === 0 ? "fresh" : "legacy";
  console.log(state);
}

main()
  .catch((err) => {
    console.error("Could not read the database schema state:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
