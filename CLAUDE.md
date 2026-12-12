# Atrium -- Claude Code Context

## Project Overview

Atrium is a self-hosted client portal for agencies/freelancers. Monorepo with Turborepo + Bun.

## Architecture

```
apps/api/       NestJS 11 REST API (port 3001)
apps/web/       Next.js 15 + React 19 frontend (port 3000)
packages/database/  Prisma ORM schema, client, seed
packages/shared/    Shared types and constants
packages/email/     React Email templates (compiled to CJS)
e2e/            Playwright end-to-end tests
docker/         Production Dockerfiles + entrypoint
```

## Commands

```bash
bun run dev             # Start dev (Postgres + API + Web)
bun run build           # Build all packages and apps
bun run test            # Unit tests (Bun test runner)
bun run test:e2e        # Playwright e2e tests
bun run test:all        # Unit + e2e
bun run db:generate     # Regenerate Prisma client
bun run db:migrate:new x      # Write a migration from schema.prisma edits (uses a scratch shadow DB, never your dev DB)
bun run db:migrate:deploy    # Apply pending migrations
bun run db:migrate:check     # Fail if schema.prisma and migrations differ (needs SHADOW_DATABASE_URL)
bun run db:push         # Push schema without a migration (prototyping only)
bun run db:seed         # Seed demo data
```

## Development Workflow

`bun run dev` runs `scripts/dev.ts` which:
1. Starts Postgres via `docker-compose.dev.yml`
2. Generates Prisma client + `prisma migrate deploy` (a dev DB from before migrations falls back to `db push` without data loss; it never resets)
3. Runs `turbo dev` (builds workspace deps first via `^build`, then starts API + Web)

The API uses `nest start --watch` for hot reload. The web app uses Next.js dev server.

## API Structure (apps/api)

- **Auth**: `auth/` -- Better Auth proxy controller, session middleware
- **Projects**: `projects/` -- CRUD, status management
- **Files**: `files/` -- Upload/download, storage provider abstraction (local/S3/MinIO/R2)
- **Branding**: `branding/` -- Org customization (colors, logo)
- **Clients**: `clients/` -- Member management (team and portal clients), invitations, `/clients/me/profile` (a portal client's own contact fields)
- **Updates**: `updates/` -- Project progress updates with image attachments
- **Onboarding**: `onboarding/` -- Signup endpoint
- **Mail**: `mail/` -- Resend integration with React Email templates
- **API keys**: `api-keys/` -- `atr_` bearer keys (hashed), resolved in `SessionMiddleware` into the same `req.user/organization/member` as cookie sessions
- **MCP**: `mcp/` -- stateless MCP server at `POST /api/mcp`; tools in `mcp/tools/*.tools.ts` are thin adapters over existing services. The controller is `@Public()` and checks identity itself
- **MCP auth**: `mcp-auth/` -- OAuth tokens (`@better-auth/mcp` plugin, opaque tokens stored hashed) → workspace-bound actor via `McpGrant`; honoured only on `/api/mcp`. Kept out of `mcp/` to avoid a module cycle with `AuthModule`
- **Integrations**: `integrations/` -- Slack/Discord/signed-webhook destinations. `NotificationsService` calls `IntegrationDispatcher.dispatch()` from each `notify*` method; deliveries are rows retried by a per-minute cron (`SKIP LOCKED` claim). Pro feature (`integrations`)
- **Contacts**: `contacts/` -- contacts, companies, lead sources, revenue, follow-up reminders cron, CSV import/export, portal access (a client is a contact with a login; `access=portal|pending|none` filter). Owner/admin only, free on all plans
- **Contact sync**: `contact-sync/` -- keeps `Contact`/`ProjectContact` in step with invites, project clients, account deletion and invoice payments; boot backfill
- **Health**: `health.controller.ts` -- DB connectivity check

Global middleware/guards applied in `app.module.ts` and `main.ts`:
- `AuthGuard` + `RolesGuard` are **not** global. Every controller must declare
  `@UseGuards(AuthGuard, ...)` or `@Public()` at class level — a controller with
  neither is reachable anonymously. (Global guards are Throttler, CSRF, Plan,
  PreviewMode.)
- `ThrottlerGuard` (100 req/min)
- `ValidationPipe` (whitelist + forbidNonWhitelisted)
- `AllExceptionsFilter` (hides stack traces)
- Helmet CSP + CORS (single origin)

## Web App Structure (apps/web)

Next.js App Router with route groups:
- `(auth)/` -- `/login`, `/signup`, `/forgot-password`, `/reset-password`, `/accept-invite`
- `(dashboard)/` -- `/dashboard`, `/dashboard/projects`, `/dashboard/projects/[id]`, `/dashboard/contacts`, `/dashboard/settings/{account,workspace,team,payments}` (Team = staff; `/dashboard/team` redirects)
- `(portal)/` -- `/portal`, `/portal/projects`, `/portal/projects/[id]`

## Database (packages/database)

PostgreSQL 16 via Prisma. Key models:
- `User`, `Session`, `Account`, `Organization`, `Member`, `Invitation` (Better Auth)
- `Project`, `ProjectClient`, `File`, `ProjectUpdate`, `Branding`, `ProjectStatus` (app)

Schema: `packages/database/prisma/schema.prisma`

Migrations: `packages/database/prisma/migrations/` (Prisma Migrate; `0_init` is the baseline and also
creates `pg_trgm` and the partial unique index `time_entry_one_running_per_user`).
**Every schema change needs a migration**: edit schema.prisma, run `bun run db:migrate:new x`,
review the SQL, commit the folder. CI runs `db:migrate:check` and fails a PR whose schema and
migrations differ. Never hand-edit an applied migration.

`packages/database/scripts/migrate-on-start.sh` is what the Docker images run on start: `migrate deploy`,
plus a one-time upgrade for installs from before migrations (no `_prisma_migrations`): legacy columns'
data moved via `stash-legacy-columns.ts` and the `migrate-*` scripts, `db push` without
`--accept-data-loss` (FATAL unless `ATRIUM_ACCEPT_DATA_LOSS=true`), then `migrate resolve --applied 0_init`.

## Email Package (packages/email)

React Email templates compiled to CommonJS (`module: "commonjs"` in tsconfig). The `main` field points to `dist/index.js` -- the package must be built before the API can start. Turbo handles this via `"dev": { "dependsOn": ["^build"] }`.

## Environment

Required env vars (API refuses to start without them):
- `DATABASE_URL` -- Postgres connection string
- `BETTER_AUTH_SECRET` -- Auth token signing key (min 32 chars)

See `.env.example` for all variables.

## Testing

- **Unit tests**: `apps/api/src/**/*.spec.ts` using Bun's test runner. No I/O --
  these must pass with no database running.
  Bun's `mock.module` is process-wide and file order differs between macOS and
  Linux, so any spec whose code renders an email must `import "../common/testing/mock-email"`
  instead of registering its own `@atrium/email` / `@react-email/render` mock.
- **Integration tests**: `apps/api/test/integration/*.integration.spec.ts`. These
  use a real `PrismaService` and truncate whole tables between cases, so they run
  only against a disposable database. `bun run test:integration` provisions one
  (`docker-compose.test.yml`, Postgres on 5433, tmpfs-backed, database
  `atrium_test`). `test/integration/guard.ts` refuses to run against any database
  whose name doesn't end in `_test` -- pointing these at your dev `DATABASE_URL`
  would delete every project, task and invoice you have.
- **E2E tests**: `e2e/tests/*.e2e.ts` using Playwright
- E2E global setup (`e2e/global-setup.ts`) creates a unique test account per run
- Playwright auto-starts servers when not already running

## Docker

- `docker-compose.dev.yml` -- Postgres only (for local dev)
- `docker-compose.yml` -- Full production stack (Postgres + API + Web)
- Both Dockerfiles use `oven/bun:1`, multi-stage builds, non-root `bun` user, `NODE_ENV=production`
- Entrypoints run `packages/database/scripts/migrate-on-start.sh` (`prisma migrate deploy`) before starting; `SKIP_DB_MIGRATE=true` skips it
- DB credentials and URLs are parameterized with defaults

## Feature Development Rules

- **Every new feature must include Playwright e2e tests.** When adding new pages, API endpoints, or user-facing functionality, always create corresponding tests in `e2e/tests/`. Follow the patterns in existing test files (auth, projects, portal, etc.). This is not optional — no feature is complete without e2e coverage.

## Key Patterns

- Workspace packages referenced via `workspace:*` in package.json
- Auth uses Better Auth with NestJS proxy pattern (Express req -> Web API Request -> Better Auth -> Express res)
- Storage is abstracted behind `StorageProvider` interface with DI token `STORAGE_PROVIDER`
- Roles: `owner`, `admin`, `member` -- enforced via `@Roles()` decorator + `RolesGuard`
- Public endpoints use `@Public()` decorator to bypass auth
- Rate limiting skipped on health check via `@SkipThrottle()`

## Git

- Never add `Co-Authored-By` lines to commit messages. All commits should show only the user as author.
- **Releases mean tagging, not PRs.** When asked to "create a release", create a git tag on `main` (e.g. `git tag v1.4.3 && git push origin v1.4.3`). Do not open a PR for a release. PRs are for feature branches merging into main.
