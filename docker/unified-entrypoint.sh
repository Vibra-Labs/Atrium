#!/bin/sh
set -e

echo "=== Atrium Starting ==="

# Caddy rewrites the Origin of every /api request to WEB_URL, and the API only
# trusts that origin. Left unset, the first sign-in works (no cookie, so the
# origin is never checked) and every later one fails with "Invalid origin".
# A warning for now: existing installs without it still mostly work, and
# refusing to start would take them down on their next update.
if [ -z "${WEB_URL}" ]; then
  echo "WARNING: WEB_URL is not set. Sign-in will fail with \"Invalid origin\" after the first login."
  echo "WARNING: Set it to the public URL users open Atrium at, e.g. WEB_URL=https://atrium.example.com"
  echo "WARNING: (or http://<host>:<port> when accessing without a domain). See docs/docker.md."
fi

# The image serves the web app and the API from one origin, so the API's public
# URL (Better Auth base URL, OAuth metadata, logo links in email) is WEB_URL
# unless the operator says otherwise.
if [ -z "${API_URL}" ] && [ -n "${WEB_URL}" ]; then
  export API_URL="${WEB_URL}"
fi

PG_RUNNING=false

# Start built-in PostgreSQL if no external DATABASE_URL is provided
if [ "${USE_BUILT_IN_DB}" = "true" ] || [ -z "${DATABASE_URL}" ]; then
  echo "Starting built-in PostgreSQL..."
  export PGDATA="/var/lib/postgresql/data"
  DB_USER="${POSTGRES_USER:-atrium}"
  DB_PASS="${POSTGRES_PASSWORD:-atrium}"
  DB_NAME="${POSTGRES_DB:-atrium}"
  PG_BIN="/usr/lib/postgresql/16/bin"

  # Initialize database if needed
  if [ ! -f "$PGDATA/PG_VERSION" ]; then
    echo "Initializing PostgreSQL data directory..."
    "$PG_BIN/initdb" -D "$PGDATA" -U "$DB_USER" --auth=trust >/dev/null 2>&1
    echo "listen_addresses = '127.0.0.1'" >> "$PGDATA/postgresql.conf"
    echo "unix_socket_directories = '/tmp'" >> "$PGDATA/postgresql.conf"

    # Start temporarily to create database and set password
    "$PG_BIN/pg_ctl" -D "$PGDATA" -w start -o "-k /tmp" >/dev/null 2>&1
    # -d postgres: psql otherwise picks a database named after the user, which
    # does not exist yet, and under `set -e` that failure stops the container.
    "$PG_BIN/psql" -U "$DB_USER" -h /tmp -d postgres -c "ALTER USER $DB_USER PASSWORD '$DB_PASS';" >/dev/null 2>&1
    "$PG_BIN/psql" -U "$DB_USER" -h /tmp -d postgres -c "CREATE DATABASE $DB_NAME;" >/dev/null 2>&1 || true
    "$PG_BIN/pg_ctl" -D "$PGDATA" -w stop >/dev/null 2>&1
  fi

  "$PG_BIN/pg_ctl" -D "$PGDATA" -w start -o "-k /tmp" >/dev/null 2>&1
  PG_RUNNING=true
  echo "PostgreSQL started."
  export DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}"
else
  echo "Using external database: ${DATABASE_URL%%@*}@***"
fi

# Ensure DIRECT_URL is set (Prisma schema references it; falls back to DATABASE_URL)
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"

# Sync database schema (skip with SKIP_DB_PUSH=true for pooled connections)
cd /app
if [ "${SKIP_DB_PUSH}" = "true" ]; then
  echo "Skipping database schema push (SKIP_DB_PUSH=true)"
else
  MIGRATION_URL="${DIRECT_URL:-$DATABASE_URL}"

  # Extensions the schema needs (pg_trgm for the search indexes); must exist before db push
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/ensure-extensions.ts

  # Old MCP OAuth tables (Better Auth <1.7) clash with the new ones; must go before db push
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/drop-legacy-oauth-tables.ts

  # First, create new tables without dropping old columns
  echo "Creating new tables..."
  DATABASE_URL="$MIGRATION_URL" ./packages/database/node_modules/.bin/prisma db push --schema=./packages/database/prisma/schema.prisma --skip-generate 2>/dev/null || true

  # Migrate legacy document data from file table to document table
  echo "Running data migrations..."
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/migrate-file-documents.ts || true
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/migrate-task-completed-to-status.ts || true

  # Full schema sync. Refuses to drop data unless ATRIUM_ACCEPT_DATA_LOSS=true
  echo "Syncing database schema..."
  PUSH_FLAGS="--skip-generate"
  if [ "${ATRIUM_ACCEPT_DATA_LOSS}" = "true" ]; then
    echo "WARNING: ATRIUM_ACCEPT_DATA_LOSS=true, schema sync may drop columns or tables that hold data."
    PUSH_FLAGS="$PUSH_FLAGS --accept-data-loss"
  fi
  # shellcheck disable=SC2086
  if ! DATABASE_URL="$MIGRATION_URL" ./packages/database/node_modules/.bin/prisma db push --schema=./packages/database/prisma/schema.prisma $PUSH_FLAGS; then
    echo "FATAL: Database schema sync failed. If the output above warns about data loss,"
    echo "this version would drop columns or tables that still hold data. Back up the database,"
    echo "then either pin the image to the version you were running (vibralabs/atrium:X.Y.Z)"
    echo "or restart once with ATRIUM_ACCEPT_DATA_LOSS=true to apply the change."
    exit 1
  fi
  echo "Database schema synced."

  # Apply partial unique index on time_entry (one running entry per user)
  DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/migrate-time-entry-running-unique.ts || true

  # Apply Row Level Security (locks out Supabase anon/authenticated roles)
  # Only needed when using Supabase — set SUPABASE=true to activate
  if [ "${SUPABASE}" = "true" ]; then
    echo "Applying Row Level Security..."
    DATABASE_URL="$MIGRATION_URL" bun run ./packages/database/scripts/apply-rls.ts
    echo "RLS applied."
  fi
fi

# Start NestJS API in background
echo "Starting API server on :3001..."
cd /app/apps/api
PORT=3001 node -e "
process.on('uncaughtException', (e) => { console.error('API UNCAUGHT:', e.stack || e); process.exit(1); });
process.on('unhandledRejection', (e) => { console.error('API UNHANDLED REJECTION:', e?.stack || e); process.exit(1); });
try { require('./dist/main'); }
catch(e) { console.error('API FATAL:', e.stack || e); process.exit(1); }
" &
API_PID=$!

# Start Next.js in background. Server-side rendering talks to the API inside
# the container; API_URL above is the public address, which the container may
# not be able to reach (remapped ports, no hairpin NAT, Cloudflare Access).
echo "Starting Web server on :3000..."
cd /app
INTERNAL_API_URL="${INTERNAL_API_URL:-http://127.0.0.1:3001}" HOSTNAME=127.0.0.1 PORT=3000 node apps/web/server.js &
WEB_PID=$!

# Graceful shutdown
cleanup() {
  kill $API_PID $WEB_PID 2>/dev/null
  wait $API_PID $WEB_PID 2>/dev/null
  if [ "$PG_RUNNING" = "true" ]; then
    echo "Stopping PostgreSQL..."
    /usr/lib/postgresql/16/bin/pg_ctl -D "$PGDATA" -w stop >/dev/null 2>&1
  fi
}
trap cleanup TERM INT

# Wait for API to be ready
echo "Waiting for API..."
for i in $(seq 1 30); do
  if ! kill -0 $API_PID 2>/dev/null; then
    echo "API failed to start. Check logs above."
    break
  fi
  if wget -qO- http://127.0.0.1:3001/api/health >/dev/null 2>&1; then
    echo "API ready (took ${i}s)"
    break
  fi
  sleep 1
done

# Start Caddy reverse proxy in foreground
echo "Starting reverse proxy on :8080..."
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
