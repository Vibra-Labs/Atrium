# Development

## Project Structure

```
atrium/
  apps/
    api/              NestJS REST API
    web/              Next.js frontend (dashboard + portal)
  packages/
    database/         Prisma schema, client, migrations, seed
    shared/           Shared types, constants, utilities
    email/            Email templates (React Email)
  e2e/                Playwright end-to-end tests
  docker/             Production Dockerfiles
```

## Scripts Reference

Run from the repository root with `bun run <script>`.

| Script       | Description                                          |
|--------------|------------------------------------------------------|
| `setup`      | One-command bootstrap (env, Docker, deps, DB, seed)  |
| `dev`        | Start all services in development mode               |
| `build`      | Build all packages and apps                          |
| `test`       | Run unit tests across all packages                   |
| `test:e2e`   | Run Playwright end-to-end tests                      |
| `test:all`   | Run unit tests + e2e tests                           |
| `lint`       | Lint all packages                                    |
| `db:generate`| Regenerate the Prisma client                         |
| `db:migrate` | Create a migration from your schema.prisma edits (`--name x`) |
| `db:migrate:deploy` | Apply pending migrations                       |
| `db:migrate:check` | Fail if schema.prisma and the migrations differ (needs `SHADOW_DATABASE_URL`) |
| `db:push`    | Push schema.prisma straight to the database (prototyping only) |
| `db:seed`    | Seed the database with demo data                     |
| `clean`      | Remove build artifacts                               |

## Schema changes

The schema is versioned with Prisma Migrate (`packages/database/prisma/migrations/`).
Every change to `schema.prisma` needs a migration:

1. Edit `packages/database/prisma/schema.prisma`.
2. Run `bun run db:migrate:new short_description`. It writes
   `prisma/migrations/<timestamp>_short_description/migration.sql` and doesn't
   touch your dev database: Prisma replays the existing migrations into a
   scratch database (`<your db>_shadow` on the same server, created if needed,
   or `SHADOW_DATABASE_URL`) and diffs that against the schema. It warns if the
   SQL drops anything.
3. Read the SQL. Add any data backfill the change needs (an `UPDATE` in the
   same file). You can also write a migration by hand: a new folder with a
   later timestamp and a `migration.sql`, with `schema.prisma` updated to match.
4. Run `bun run dev` (or `bun run db:migrate:deploy`) to apply it.
5. Commit the migration folder with the schema change.

Self-hosted installs need nothing: the container applies new migrations with
`prisma migrate deploy` every time it starts.

CI fails a pull request whose `schema.prisma` and migrations differ. To check
locally, point `SHADOW_DATABASE_URL` at an empty scratch database and run
`bun run db:migrate:check`.

`bun run dev` applies migrations with `prisma migrate deploy`, which never
resets a database. A dev database created before migrations is still synced
with `prisma db push` (it never drops data); recreate it to move it to
migrations. Avoid `bun run db:migrate` (`prisma migrate dev`) on a dev database
with drift from other branches: it offers to reset the database.


```bash
bun run test          # Unit tests (Bun test runner)
bun run test:e2e      # E2E tests (Playwright, requires servers running)
bun run test:all      # Both
```

E2E tests auto-start the API and web servers when not already running. They create a unique test account per run and authenticate via the API before executing browser tests.
