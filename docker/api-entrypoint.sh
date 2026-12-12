#!/bin/sh
set -e

# The image's working directory is apps/api; the database scripts live under /app.
# schema.prisma reads DIRECT_URL, so default it to DATABASE_URL.
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"
MIGRATION_URL="$DIRECT_URL"

# Apply database migrations (see packages/database/scripts/migrate-on-start.sh).
# SKIP_DB_MIGRATE=true (or the older SKIP_DB_PUSH=true) leaves the schema to you.
if [ "${SKIP_DB_MIGRATE:-$SKIP_DB_PUSH}" = "true" ]; then
  echo "Skipping database migrations (SKIP_DB_MIGRATE=true)"
else
  echo "Applying database migrations..."
  DATABASE_URL="$MIGRATION_URL" sh /app/packages/database/scripts/migrate-on-start.sh
  echo "Database ready."

  if [ "${SUPABASE}" = "true" ]; then
    echo "Applying Row Level Security..."
    DATABASE_URL="$MIGRATION_URL" bun run /app/packages/database/scripts/apply-rls.ts
    echo "RLS applied."
  fi
fi

exec bun run start:prod
