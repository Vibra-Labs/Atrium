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
2. Run `bun run db:migrate --name short_description`. It writes
   `prisma/migrations/<timestamp>_short_description/migration.sql` without
   applying it. Read it, and add any data backfill the change needs.
3. Run `bun run dev` (or `bun run db:migrate:deploy`) to apply it.
4. Commit the migration folder with the schema change.

CI fails a pull request whose `schema.prisma` and migrations differ. To check
locally, point `SHADOW_DATABASE_URL` at an empty scratch database and run
`bun run db:migrate:check`.

`bun run dev` applies migrations with `prisma migrate deploy`, which never
resets a database. A dev database created before migrations is still synced
with `prisma db push` (it never drops data); recreate it to move it to
migrations. `db:migrate` needs a dev database on migrations: if Prisma reports
drift and offers to reset, say no unless you are happy to lose its data.


```bash
bun run test          # Unit tests (Bun test runner)
bun run test:e2e      # E2E tests (Playwright, requires servers running)
bun run test:all      # Both
```

E2E tests auto-start the API and web servers when not already running. They create a unique test account per run and authenticate via the API before executing browser tests.
