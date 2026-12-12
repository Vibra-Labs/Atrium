import { existsSync, readFileSync, writeFileSync } from "fs";
import { randomBytes } from "crypto";
import { join } from "path";
import { $ } from "bun";

const root = join(import.meta.dirname, "..");
const dbDir = join(root, "packages/database");

function loadEnv(filePath: string) {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq);
    if (process.env[key] !== undefined) continue;
    let val = trimmed.slice(eq + 1);
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

async function main() {
  const envPath = join(root, ".env");

  // Copy .env.example if .env doesn't exist
  if (!existsSync(envPath)) {
    // Replace the placeholder secret; the API rejects it in production
    const secret: string = randomBytes(32).toString("base64");
    const example: string = readFileSync(join(root, ".env.example"), "utf-8");
    writeFileSync(envPath, example.replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET="${secret}"`));
    console.log("Created .env from .env.example with a generated BETTER_AUTH_SECRET");
  }

  loadEnv(envPath);

  // Start PostgreSQL if docker is available
  try {
    await $`docker compose -f docker-compose.dev.yml up -d`.cwd(root).quiet();
    console.log("PostgreSQL container started");

    // Wait for Postgres to accept connections
    for (let i = 0; i < 30; i++) {
      try {
        await $`docker compose -f docker-compose.dev.yml exec -T postgres pg_isready -U atrium`.cwd(root).quiet();
        break;
      } catch {
        if (i === 29) console.warn("Warning: PostgreSQL may not be ready");
        await Bun.sleep(1000);
      }
    }
  } catch {
    console.warn("Warning: Docker not available — make sure PostgreSQL is running manually");
  }

  // Generate Prisma client and apply migrations
  // Always run generate — bun hoists to node_modules/.bun/ so checking existence is unreliable
  console.log("Generating Prisma client...");
  await $`bunx prisma generate`.cwd(dbDir).quiet();

  console.log("Applying database migrations...");
  try {
    // pg_trgm must exist first: the schema's search indexes use gin_trgm_ops.
    await $`bun run ./scripts/ensure-extensions.ts`.cwd(dbDir);
  } catch {
    console.warn("Warning: Could not create the pg_trgm extension — migrations will fail");
  }

  let state: string = "unknown";
  try {
    state = (await $`bun run ./scripts/migration-state.ts`.cwd(dbDir).text()).trim();
  } catch (err) {
    console.warn("Warning: Could not read the database schema state:", err);
  }

  if (state === "legacy") {
    // A dev database from before migrations (often drifted by other branches).
    // `prisma migrate dev` would offer to reset it, so keep syncing it with a
    // db push that refuses to drop data, and never reset it here.
    console.log(
      "This dev database predates migrations, so it is synced with `prisma db push`.\n" +
        "To move it to migrations, recreate it (docker compose -f docker-compose.dev.yml down -v)\n" +
        "or, once it matches schema.prisma, run `bunx prisma migrate resolve --applied 0_init` in packages/database.",
    );
    try {
      // Old MCP OAuth tables (Better Auth <1.7) clash with the new ones.
      await $`bun run ./scripts/drop-legacy-oauth-tables.ts`.cwd(dbDir);
    } catch {
      console.warn("Warning: Could not remove the old MCP OAuth tables — the schema push may fail");
    }
    try {
      await $`bunx prisma db push --skip-generate`.cwd(dbDir).quiet();
    } catch {
      console.warn("Warning: Could not push database schema (it may need data dropped) — the API may fail to start");
    }
    try {
      await $`bun run ./scripts/migrate-time-entry-running-unique.ts`.cwd(dbDir).quiet();
    } catch (err) {
      console.warn("Warning: Could not apply time_entry running unique index:", err);
    }
  } else {
    try {
      await $`bunx prisma migrate deploy`.cwd(dbDir).quiet();
    } catch (err) {
      console.warn("Warning: Could not apply database migrations — the API may fail to start:", err);
    }
  }

  // Run turbo dev
  const turbo = Bun.spawn(["bunx", "turbo", "run", "dev"], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
    env: process.env,
  });

  await turbo.exited;
}

main().catch((err) => {
  console.error("Dev startup failed:", err.message);
  process.exit(1);
});
