/**
 * Enables Row Level Security on every table in the public schema and revokes
 * anon/authenticated access, on Supabase databases. Runs after migrations on
 * every start (migrate-on-start.sh), and by hand with `bun run db:rls`.
 * Idempotent; a no-op on Postgres without Supabase's roles.
 */
import { PrismaClient } from "@prisma/client";
import { rlsStatementsFor, shouldApplyRls, type RlsDecision } from "../rls/rls-statements";

const prisma: PrismaClient = new PrismaClient();

async function main(): Promise<void> {
  const roles: { count: bigint }[] =
    await prisma.$queryRaw`SELECT count(*) AS count FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`;
  const decision: RlsDecision = shouldApplyRls({
    hasSupabaseRoles: Number(roles[0]?.count ?? 0) === 2,
    supabaseFlag: process.env.SUPABASE,
  });

  if (decision === "skip") {
    console.log("No Supabase anon/authenticated roles; Row Level Security not needed.");
    return;
  }
  if (decision === "missing-roles") {
    throw new Error("SUPABASE=true but the database has no anon/authenticated roles. Is DATABASE_URL the Supabase database?");
  }

  const rows: { tablename: string }[] =
    await prisma.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
  const statements: string[] = rlsStatementsFor(rows.map((r: { tablename: string }) => r.tablename));

  await prisma.$transaction(statements.map((stmt: string) => prisma.$executeRawUnsafe(stmt)));
  console.log(`Row Level Security applied to ${rows.length} tables.`);
}

main()
  .catch((err: unknown) => {
    console.error("Failed to apply Row Level Security:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
