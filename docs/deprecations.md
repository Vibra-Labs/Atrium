# Deprecations

Things that still work but are scheduled for removal. Before a major release,
go through this list: remove what is due, note it under "Removed" in
CHANGELOG.md, and delete the entry here.

| Deprecated | Use instead | Since | Remove in | Where |
|------------|-------------|-------|-----------|-------|
| `BETTER_AUTH_URL` env var | `API_URL` (same value) | 1.4 | 2.0.0 | `apps/api/src/common/helpers/public-api-url.ts` |
| `SKIP_DB_PUSH` env var | `SKIP_DB_MIGRATE` (same value) | 1.18.0 | 2.0.0 | `docker/unified-entrypoint.sh`, `docker/api-entrypoint.sh` |
| `NEXT_PUBLIC_TRACKERS` env var | `ATRIUM_TRACKERS` (same value) | next release after 1.12.1 | 2.0.0 | `apps/web/src/lib/trackers.ts` |

## `BETTER_AUTH_URL`

The name of `API_URL` before 1.4, still read as a fallback. Nothing warns when
only the old name is set, so add a startup warning before removing it.

To remove it, drop the fallback in `public-api-url.ts`, `public-url.ts` and
`secure-cookies.ts` (all in `apps/api/src/common/helpers/`) and in
`apps/api/src/instrument.ts`, and the entries in `turbo.json` and
`.github/workflows/test.yml`.

## `SKIP_DB_PUSH`

The name of `SKIP_DB_MIGRATE` from when the container ran `prisma db push`.
Nothing warns when only the old name is set. Removing it without a warning
would start running migrations on installs that opted out, so add one first.

To remove it, drop the fallback in both entrypoints and the mentions in
`.env.example`, `README.md`, `docs/docker.md`, `docs/portainer.md` and
`docker/DOCKERHUB.md`.

## `NEXT_PUBLIC_TRACKERS`

Next.js replaces `process.env.NEXT_PUBLIC_*` with its build-time value, even in
server code. Images built without the variable ignored the runtime value, which
silently stopped analytics from September to October 2026. Trackers are now
read at runtime from `ATRIUM_TRACKERS`, falling back to `NEXT_PUBLIC_TRACKERS`.
The web server logs a warning at startup when only the old name is set.

To remove it:

- Drop the `|| env.NEXT_PUBLIC_TRACKERS` fallback and
  `trackersDeprecationWarning` in `apps/web/src/lib/trackers.ts`, plus its call
  in `apps/web/src/instrumentation.ts` and their tests.
- Remove the fallback mention in `docs/telemetry.md`.
- Add a "Removed" note to CHANGELOG.md telling operators to rename the variable.
