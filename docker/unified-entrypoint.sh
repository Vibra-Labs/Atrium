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
API_PID=
WEB_PID=
CADDY_PID=

# Stop everything, Postgres last. The fast mode disconnects any client that is
# left, so a slow one can't push this past Docker's 10-second stop timeout.
cleanup() {
  trap '' TERM INT
  for pid in $CADDY_PID $WEB_PID $API_PID; do
    kill "$pid" 2>/dev/null || true
  done
  if [ "$PG_RUNNING" = "true" ]; then
    echo "Stopping PostgreSQL..."
    if /usr/lib/postgresql/16/bin/pg_ctl -D "$PGDATA" -w -m fast stop >/dev/null 2>&1; then
      echo "PostgreSQL stopped."
    else
      echo "WARNING: PostgreSQL did not stop cleanly; it will recover on the next start."
    fi
  fi
}

# Run cleanup however the script ends: docker stop, a failed migration, or Caddy
# exiting. Called only once the database is set up, because a stop between the
# setup steps would leave it half-created.
stop_cleanly() {
  trap cleanup EXIT
  trap 'exit 0' TERM INT
}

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

  PG_RUNNING=true
  stop_cleanly
  "$PG_BIN/pg_ctl" -D "$PGDATA" -w start -o "-k /tmp" >/dev/null 2>&1
  echo "PostgreSQL started."
  export DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@127.0.0.1:5432/${DB_NAME}"
else
  # Print no part of the URL: it carries credentials, and logs get shared.
  echo "Using external database."
  stop_cleanly
fi

# Ensure DIRECT_URL is set (Prisma schema references it; falls back to DATABASE_URL)
export DIRECT_URL="${DIRECT_URL:-$DATABASE_URL}"

# Apply database migrations (see packages/database/scripts/migrate-on-start.sh).
# SKIP_DB_MIGRATE=true (or the older SKIP_DB_PUSH=true) leaves the schema to you.
cd /app
if [ "${SKIP_DB_MIGRATE:-$SKIP_DB_PUSH}" = "true" ]; then
  echo "Skipping database migrations (SKIP_DB_MIGRATE=true)"
else
  MIGRATION_URL="${DIRECT_URL:-$DATABASE_URL}"
  echo "Applying database migrations..."
  DATABASE_URL="$MIGRATION_URL" sh ./packages/database/scripts/migrate-on-start.sh
  echo "Database schema up to date."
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

# Wait for API to be ready
echo "Waiting for API..."
for i in $(seq 1 30); do
  if ! kill -0 $API_PID 2>/dev/null; then
    echo "API failed to start. Check logs above."
    break
  fi
  if curl -sf http://127.0.0.1:3001/api/health >/dev/null 2>&1; then
    echo "API ready (took ${i}s)"
    break
  fi
  sleep 1
done

# TRUSTED_PROXIES may be separated by commas or spaces. Caddy takes only spaces, and
# refuses to start on a comma.
if [ -n "${TRUSTED_PROXIES:-}" ]; then
  TRUSTED_PROXIES="$(printf '%s' "$TRUSTED_PROXIES" | tr -s ', \t\n' ' ' | sed 's/^ //; s/ $//')"
  export TRUSTED_PROXIES
fi

# Start Caddy reverse proxy. Not with exec: this shell has to stay to run cleanup.
echo "Starting reverse proxy on :8080..."
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
CADDY_PID=$!

# The container lives as long as Caddy does
STATUS=0
wait "$CADDY_PID" || STATUS=$?
exit "$STATUS"
