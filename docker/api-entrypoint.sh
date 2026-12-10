#!/bin/sh
set -e

MIGRATION_URL="${DIRECT_URL:-$DATABASE_URL}"

# Extensions the schema needs (pg_trgm for the search indexes); must exist before db push
DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/ensure-extensions.ts

# Old MCP OAuth tables (Better Auth <1.7) clash with the new ones; must go before db push
DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/drop-legacy-oauth-tables.ts

# Phase 1: Create new tables/columns without dropping legacy ones
echo "Running database schema sync (phase 1: additive)..."
DATABASE_URL="$MIGRATION_URL" bunx prisma db push --schema=./packages/database/prisma/schema.prisma --skip-generate 2>/dev/null || true

# Phase 2: Data migrations (idempotent; legacy columns still present)
echo "Running data migrations..."
DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/migrate-task-completed-to-status.ts

# Phase 3: Full schema sync. Refuses to drop data unless ATRIUM_ACCEPT_DATA_LOSS=true
echo "Running database schema sync (phase 2)..."
PUSH_FLAGS="--skip-generate"
if [ "${ATRIUM_ACCEPT_DATA_LOSS}" = "true" ]; then
  echo "WARNING: ATRIUM_ACCEPT_DATA_LOSS=true, schema sync may drop columns or tables that hold data."
  PUSH_FLAGS="$PUSH_FLAGS --accept-data-loss"
fi
# shellcheck disable=SC2086
if ! DATABASE_URL="$MIGRATION_URL" bunx prisma db push --schema=./packages/database/prisma/schema.prisma $PUSH_FLAGS; then
  echo "FATAL: Database schema sync failed. If the output above warns about data loss,"
  echo "this version would drop columns or tables that still hold data. Back up the database,"
  echo "then either pin the image to the version you were running (vibralabs/atrium:X.Y.Z)"
  echo "or restart once with ATRIUM_ACCEPT_DATA_LOSS=true to apply the change."
  exit 1
fi
echo "Database ready."

# Apply partial unique index on time_entry (one running entry per user)
DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/migrate-time-entry-running-unique.ts || true

if [ "${SUPABASE}" = "true" ]; then
  echo "Applying Row Level Security..."
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/apply-rls.ts
  echo "RLS applied."
fi

exec bun run start:prod
