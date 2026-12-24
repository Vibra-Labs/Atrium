# Grab Caddy binary from official image
FROM caddy:2-alpine AS caddy

# Base image
FROM oven/bun:1 AS base
WORKDIR /app

# Install all workspace dependencies
FROM base AS deps
# bunfig.toml turns off automatic peer installs; without it the image gets extra packages
COPY package.json bun.lock* bunfig.toml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/database/package.json ./packages/database/
COPY packages/shared/package.json ./packages/shared/
COPY packages/email/package.json ./packages/email/
RUN bun install --frozen-lockfile

# Runtime dependencies of the API and the migration scripts, without dev tooling.
# The web app brings its own in its standalone output.
FROM base AS prod-deps
COPY package.json bun.lock* bunfig.toml ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/database/package.json ./packages/database/
COPY packages/shared/package.json ./packages/shared/
COPY packages/email/package.json ./packages/email/
RUN bun install --frozen-lockfile --production \
    --filter @atrium/api --filter @atrium/database --filter @atrium/email
COPY packages/database/prisma ./packages/database/prisma
RUN packages/database/node_modules/.bin/prisma generate --schema=packages/database/prisma/schema.prisma

# Build everything in one stage (shared deps between API and Web)
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Restore workspace node_modules (overwritten by COPY . . since .dockerignore excludes node_modules)
COPY --from=deps /app/packages/database/node_modules ./packages/database/node_modules
COPY --from=deps /app/packages/email/node_modules ./packages/email/node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
RUN packages/database/node_modules/.bin/prisma generate --schema=packages/database/prisma/schema.prisma
RUN bun run --filter @atrium/email build
RUN bun run --filter @atrium/api build
ARG NEXT_PUBLIC_API_URL=
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ARG NEXT_PUBLIC_SENTRY_DSN=
ENV NEXT_PUBLIC_SENTRY_DSN=${NEXT_PUBLIC_SENTRY_DSN}
ARG SENTRY_AUTH_TOKEN=
RUN bun run --filter @atrium/web build
# images.unoptimized is on (next.config.ts), so Next never loads sharp
RUN rm -rf apps/web/.next/standalone/node_modules/.bun/@img+* \
    apps/web/.next/standalone/node_modules/.bun/sharp@*

# Production runner. Stay on Debian: Alpine's musl sorts text differently, which
# would corrupt indexes in existing built-in databases.
FROM oven/bun:1-slim AS runner
WORKDIR /app
ENV NODE_ENV=production

# Install Caddy
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy

# Install PostgreSQL for built-in database option. curl is for health checks:
# the entrypoint's, and those platforms like Coolify run inside the container.
# The man directories are missing from slim images and the packages link into them.
ADD --chmod=644 https://www.postgresql.org/media/keys/ACCC4CF8.asc /usr/share/keyrings/pgdg.asc
RUN mkdir -p /usr/share/man/man1 /usr/share/man/man7 \
    && . /etc/os-release \
    && echo "deb [signed-by=/usr/share/keyrings/pgdg.asc] http://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl postgresql-16 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /var/lib/postgresql/data /run/postgresql \
    && chown -R bun:bun /var/lib/postgresql /run/postgresql

# Uploads dir (fallback for local storage). Everything below is copied with its
# owner set: a chown -R afterwards would store a second copy of every file.
RUN mkdir -p /app/uploads && chown bun:bun /app /app/uploads

# Copy API build artifacts
COPY --chown=bun:bun --from=prod-deps /app/node_modules ./node_modules
COPY --chown=bun:bun --from=prod-deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --chown=bun:bun --from=prod-deps /app/packages/database/node_modules ./packages/database/node_modules
COPY --chown=bun:bun --from=prod-deps /app/packages/email/node_modules ./packages/email/node_modules
COPY --chown=bun:bun --from=build /app/apps/api/dist ./apps/api/dist
COPY --chown=bun:bun apps/api/package.json ./apps/api/package.json
COPY --chown=bun:bun packages/database ./packages/database
COPY --chown=bun:bun packages/shared ./packages/shared
COPY --chown=bun:bun --from=build /app/packages/email/dist ./packages/email/dist
COPY --chown=bun:bun packages/email/package.json ./packages/email/package.json

# Copy Web standalone output
COPY --chown=bun:bun --from=build /app/apps/web/.next/standalone ./
COPY --chown=bun:bun --from=build /app/apps/web/.next/static ./apps/web/.next/static
COPY --chown=bun:bun --from=build /app/apps/web/public ./apps/web/public

# Copy Caddy config and entrypoint
COPY docker/Caddyfile /etc/caddy/Caddyfile
COPY --chown=bun:bun --chmod=755 docker/unified-entrypoint.sh /app/unified-entrypoint.sh

# Absolute: the default ./uploads resolves under apps/api, outside the volume (#133).
ENV UPLOAD_DIR=/app/uploads

USER bun
EXPOSE 8080
ENTRYPOINT ["/app/unified-entrypoint.sh"]
