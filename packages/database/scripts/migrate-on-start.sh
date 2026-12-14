#!/bin/sh
# Brings the database schema up to date. The Docker entrypoints run this on
# every start. Uses DATABASE_URL, which should be the direct (non-pooled)
# connection, and DIRECT_URL.
#
#   fresh database     prisma migrate deploy
#   has migrations     prisma migrate deploy
#   pre-migrations     one-time upgrade: move legacy columns' data, db push to
#   install            the current schema (refusing to drop data), mark the
#                      0_init baseline applied, then prisma migrate deploy
#
# Exits non-zero, and the container with it, if anything fails.
set -e
cd "$(dirname "$0")/.."

# schema.prisma reads DIRECT_URL; migrations use it when set
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"

PRISMA=./node_modules/.bin/prisma

# pg_trgm before anything that creates the search indexes. Explains itself on failure.
bun run ./scripts/ensure-extensions.ts

STATE=$(bun run ./scripts/migration-state.ts)
case "$STATE" in
  fresh|legacy|managed) ;;
  *) echo "FATAL: Could not read the database schema state."; exit 1 ;;
esac

if [ "$STATE" = "legacy" ]; then
  echo "This database predates schema migrations. Upgrading it once..."

  # Old MCP OAuth tables (Better Auth <1.7) clash with the new ones
  bun run ./scripts/drop-legacy-oauth-tables.ts
  # Data in columns the current schema no longer has goes to atrium_legacy.*
  bun run ./scripts/stash-legacy-columns.ts

  push_failed() {
    echo "FATAL: Could not bring the database to the current schema. If the output above"
    echo "warns about data loss, this version would drop columns or tables that still hold"
    echo "data. Back up the database, then either pin the image to the version you were"
    echo "running (vibralabs/atrium:X.Y.Z) or restart once with ATRIUM_ACCEPT_DATA_LOSS=true"
    echo "to apply the change. Remove the variable afterwards."
    exit 1
  }
  push() {
    "$PRISMA" db push --schema=./prisma/schema.prisma --skip-generate "$@" 2>&1
  }

  if [ "${ATRIUM_ACCEPT_DATA_LOSS}" = "true" ]; then
    echo "WARNING: ATRIUM_ACCEPT_DATA_LOSS=true, this upgrade may drop columns or tables that hold data."
    push --accept-data-loss || push_failed
  elif OUTPUT=$(push); then
    echo "$OUTPUT"
  else
    echo "$OUTPUT"
    # A new unique constraint is the one warning that loses nothing: adding it
    # fails, rather than deleting rows, if there are duplicates.
    if echo "$OUTPUT" | grep -q '•' && ! echo "$OUTPUT" | grep '•' | grep -qv 'A unique constraint covering'; then
      echo "Only new unique constraints to add; applying them."
      push --accept-data-loss || push_failed
    else
      push_failed
    fi
  fi

  bun run ./scripts/migrate-file-documents.ts
  bun run ./scripts/migrate-task-completed-to-status.ts
  # Part of the 0_init baseline, but not expressible in schema.prisma, so db push skips it
  bun run ./scripts/migrate-time-entry-running-unique.ts

  # Empty once the two scripts above have moved its data; RESTRICT keeps it otherwise
  echo "DROP SCHEMA IF EXISTS atrium_legacy RESTRICT;" | "$PRISMA" db execute --stdin --schema=./prisma/schema.prisma

  "$PRISMA" migrate resolve --schema=./prisma/schema.prisma --applied 0_init
  echo "Upgrade done. From now on the schema is updated by migrations."
fi

if ! "$PRISMA" migrate deploy --schema=./prisma/schema.prisma; then
  echo "FATAL: Database migration failed (see the error above), so Atrium will not start."
  echo "Back up the database before retrying. To go back, pin the image to the version"
  echo "you were running (vibralabs/atrium:X.Y.Z); a migration that failed part-way may"
  echo "need your backup restored or 'prisma migrate resolve'. See docs/docker.md."
  exit 1
fi

# Supabase: RLS on every table, including ones a migration just created.
# Detected from the anon/authenticated roles; a no-op elsewhere.
bun run ./scripts/apply-rls.ts
