# syntax=docker/dockerfile:1.7
# One image for the API, worker and scheduler. Compose picks the command.

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/scheduler/package.json apps/scheduler/
COPY apps/dashboard/package.json apps/dashboard/
COPY packages/config/package.json packages/config/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY packages/sdk/package.json packages/sdk/
COPY examples/package.json examples/
COPY scripts/benchmark/package.json scripts/benchmark/
COPY tests/package.json tests/
# Prisma's postinstall wants the schema, so it has to be there before install.
COPY packages/db/prisma packages/db/prisma
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile \
    --filter "@jobflow/api..." --filter "@jobflow/worker..." --filter "@jobflow/scheduler..." \
    --filter "@jobflow/examples..." --filter "@jobflow/benchmark..."

# Used by docker-compose.dev.yml: sources are mounted over this and run in watch mode.
FROM deps AS dev
COPY . .
RUN pnpm --filter "./packages/**" run build

FROM deps AS build
ARG SERVICES="--filter @jobflow/api... --filter @jobflow/worker... --filter @jobflow/scheduler... --filter @jobflow/examples... --filter @jobflow/benchmark..."
COPY . .
RUN pnpm $SERVICES run build
# `pnpm prune` ignores filters in a workspace, so reinstall production deps from
# scratch instead, then regenerate the Prisma client the reinstall threw away.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  find . -name node_modules -type d -prune -exec rm -rf {} + \
  && pnpm install --prod --frozen-lockfile --prefer-offline $SERVICES \
  && pnpm --filter @jobflow/db exec prisma generate

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000 9464 9465
CMD ["node", "apps/api/dist/main.js"]
