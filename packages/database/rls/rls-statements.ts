/**
 * Row Level Security for Supabase. Supabase exposes the public schema through its
 * Data API to the `anon` and `authenticated` roles; enabling RLS with no policies and
 * revoking their grants leaves them no access. The API connects as the tables' owner
 * (postgres), which RLS doesn't apply to, so the app is unaffected.
 *
 * Statements are built from the database's actual table list, so a new table can't be
 * missed, and returned one per string (pooled connections reject multi-statement queries).
 */
export function rlsStatementsFor(tables: string[]): string[] {
  const statements: string[] = [];
  for (const table of tables) {
    const name: string = `public."${table.replace(/"/g, '""')}"`;
    statements.push(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`);
    statements.push(`REVOKE ALL ON ${name} FROM anon, authenticated`);
  }
  // Tables this role creates later don't inherit grants to anon/authenticated.
  statements.push("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated");
  return statements;
}

export type RlsDecision = "apply" | "skip" | "missing-roles";

/** Supabase is recognised by its roles; SUPABASE=true makes their absence an error. */
export function shouldApplyRls(input: { hasSupabaseRoles: boolean; supabaseFlag: string | undefined }): RlsDecision {
  if (input.hasSupabaseRoles) return "apply";
  return input.supabaseFlag === "true" ? "missing-roles" : "skip";
}
