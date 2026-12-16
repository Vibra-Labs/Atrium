#!/bin/sh
# Regression check: the entrypoint must not print any part of an external
# DATABASE_URL's credentials (VRB-303). Runs the external-database path with
# node, caddy and wget stubbed out, so it needs no container.
set -u

SCRIPT="$(cd "$(dirname "$0")" && pwd)/unified-entrypoint.sh"
STUBS="$(mktemp -d)"
trap 'rm -rf "$STUBS"' EXIT

for cmd in node caddy wget; do
  printf '#!/bin/sh\nexit 0\n' > "$STUBS/$cmd"
  chmod +x "$STUBS/$cmd"
done

DB_USER="leakcheckuser"
DB_PASS="leakcheck-s3cret"

# The script may stop early (for example at `cd /app` outside the image); only
# its output matters here.
OUTPUT="$(
  PATH="$STUBS:$PATH" \
  DATABASE_URL="postgresql://${DB_USER}:${DB_PASS}@db.example:5432/atrium?password=${DB_PASS}" \
  WEB_URL="http://localhost:8080" \
  SKIP_DB_MIGRATE=true \
  sh "$SCRIPT" 2>&1
)"

fail=0
case "$OUTPUT" in
  *"Using external database"*) ;;
  *) echo "FAIL: external-database path did not run"; fail=1 ;;
esac
case "$OUTPUT" in
  *"$DB_PASS"*) echo "FAIL: startup output contains the database password"; fail=1 ;;
esac
case "$OUTPUT" in
  *"$DB_USER"*) echo "FAIL: startup output contains the database username"; fail=1 ;;
esac

if [ "$fail" -ne 0 ]; then
  echo "--- entrypoint output ---"
  echo "$OUTPUT"
  exit 1
fi
echo "PASS: no database credentials in startup output"
