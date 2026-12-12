import { describe, expect, it } from "bun:test";
import { rlsStatementsFor, shouldApplyRls } from "./rls-statements";

// A table left out is readable and writable through Supabase's Data API with the anon key,
// so the statements come from the database's own table list, never a hand-kept one.
describe("rlsStatementsFor", () => {
  it("enables RLS and revokes anon/authenticated access on every table it is given", () => {
    const statements: string[] = rlsStatementsFor(["user", "passkey"]);
    expect(statements).toContain('ALTER TABLE public."user" ENABLE ROW LEVEL SECURITY');
    expect(statements).toContain('REVOKE ALL ON public."user" FROM anon, authenticated');
    expect(statements).toContain('ALTER TABLE public."passkey" ENABLE ROW LEVEL SECURITY');
    expect(statements).toContain('REVOKE ALL ON public."passkey" FROM anon, authenticated');
  });

  it("stops future tables from inheriting anon/authenticated grants", () => {
    expect(rlsStatementsFor([])).toEqual([
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated",
    ]);
  });

  it("quotes table names safely", () => {
    expect(rlsStatementsFor(['we"ird'])).toContain('ALTER TABLE public."we""ird" ENABLE ROW LEVEL SECURITY');
  });

  it("emits single statements with no trailing semicolons (pooled connections reject batches)", () => {
    expect(rlsStatementsFor(["user"]).some((s: string) => s.includes(";"))).toBe(false);
  });
});

describe("shouldApplyRls", () => {
  it("applies on a database with Supabase's anon and authenticated roles, with no flag needed", () => {
    expect(shouldApplyRls({ hasSupabaseRoles: true, supabaseFlag: undefined })).toBe("apply");
  });

  it("skips a plain Postgres without those roles", () => {
    expect(shouldApplyRls({ hasSupabaseRoles: false, supabaseFlag: undefined })).toBe("skip");
  });

  it("fails when SUPABASE=true but the roles are missing, since the operator expected protection", () => {
    expect(shouldApplyRls({ hasSupabaseRoles: false, supabaseFlag: "true" })).toBe("missing-roles");
  });
});
