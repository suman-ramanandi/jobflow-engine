# Development

## Setup

Node 22, pnpm 10 (`corepack enable` picks the right version), Postgres 16, Redis 7.

```sh
docker compose -f docker-compose.dev.yml up -d postgres redis mailpit
cp .env.example .env
```

In `.env`, set `DATABASE_URL=postgresql://jobflow:jobflow@localhost:5432/jobflow?schema=public`
and any two 32+ character strings for the JWT secrets. Then:

```sh
pnpm install
pnpm build:packages   # db (Prisma client), shared, sdk
pnpm db:migrate
```

Run what you're working on, each in its own terminal:

```sh
pnpm dev:api         # nest --watch on :3000
pnpm dev:worker      # set JOBFLOW_HANDLER_MODULES first, e.g. to examples/dist/handlers/index.js
pnpm dev:scheduler
pnpm dev:dashboard   # ng serve on :4200, proxies /api and /socket.io to :3000
```

The apps import `@jobflow/shared` and `@jobflow/db` from their `dist`, so after
changing those either rebuild them or run `pnpm --filter @jobflow/shared dev` for a
watcher.

`pnpm db:seed` (with `DEMO_PASSWORD` set) creates a demo account with queues, a
schedule and an API key.

## Changing the schema

```sh
pnpm --filter @jobflow/db exec prisma migrate dev --name add_something
pnpm --filter @jobflow/db build
```

Keep migrations additive (add columns as nullable or with defaults, backfill, then
tighten in a later release) so running workers on the previous version don't break
during a deploy.

## Tests

| Command                                                | Needs                       | What                                    |
| ------------------------------------------------------ | --------------------------- | --------------------------------------- |
| `pnpm test`                                            | nothing                     | unit tests in every package             |
| `pnpm --filter @jobflow/api test:integration`          | Postgres, Redis             | API over HTTP with Supertest            |
| `pnpm --filter @jobflow/system-tests test:integration` | Postgres, Redis, built apps | real API + workers, failure simulations |
| `pnpm test:integration`                                | the above                   | both, one after the other               |
| `pnpm --filter @jobflow/e2e e2e`                       | a running stack, Chromium   | dashboard in a real browser             |

Integration tests create and truncate `jobflow_test` (set `TEST_DATABASE_URL` to use
another database whose name ends in `_test`) and use Redis db 1. The system tests
spawn worker processes from `apps/worker/dist`, so build first.

### Browser tests

`e2e/` holds Playwright tests that drive the dashboard against a running stack: sign-up
and sign-in, applications, queues and API keys, a job from submission to completion, a
failing job through the dead letter queue and back, the workers page, and inviting,
re-roling and removing a member. They don't start anything themselves:

```sh
docker compose up -d --build
pnpm --filter @jobflow/e2e exec playwright install chromium   # once
pnpm --filter @jobflow/e2e e2e                                # E2E_BASE_URL defaults to http://localhost:8080
```

Each spec file signs up its own organization, so they can run against a stack that
already has data. They run one at a time because sign-ups share the auth rate limit
(10 a minute per IP). CI runs them against the Compose stack it has just built.

## Style

- Prettier and ESLint are the arbiters: `pnpm format`, `pnpm lint`.
- Comments explain why, not what. If a comment restates the code, delete it.
- Every query on tenant data goes through `tenantScope(principal)`. A new endpoint
  without a cross-tenant test is not done.
- Errors that reach clients use the shared error shape; throw Nest HTTP exceptions
  with a clear message rather than building responses by hand.
- Commit messages: short imperative subject, a body when the why isn't obvious.
