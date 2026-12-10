# Build progress

Tracks the initial build against the project spec. Updated at the end of each phase.

## Phase 1: Foundation (done)

- pnpm workspace, strict TypeScript, ESLint, Prettier
- Prisma schema for users, organizations, members, refresh tokens, applications,
  API keys, queues, jobs, executions, events, outbox, workers, schedules, audit log,
  idempotency records; initial migration
- `@jobflow/shared`: backoff, event schemas, outbox writer, BullMQ wiring, job
  submission, schedule sync

## Phase 2: API (done)

- Auth (register, login, refresh rotation with reuse detection, logout, org switch),
  RBAC, API keys (create, rotate with grace, revoke), audit log
- Applications, queues (pause/resume, concurrency, rate limit, retry and timeout
  defaults, retention, stats, health), jobs (submit with idempotency, list/filter,
  retry, cancel, replay, priority, delete, bulk retry), dead letter queue, schedules,
  workers, events, dashboard metrics, Prometheus, health and readiness
- Request ids, structured logs, helmet, CORS, throttling, consistent error envelope

## Phase 3: Worker and scheduler (done)

- Worker runtime: queue discovery, per-queue BullMQ workers, guarded claims,
  timeouts with AbortSignal, cancellation, backoff with jitter, permanent errors,
  stalled recovery, heartbeats, Postgres outage handling, graceful drain, metrics
- Scheduler: cron and one-time schedules with time zones and no duplicates across
  instances; worker sweep, enqueue reconciliation, schedule sync, retention

## Phase 4: SDK, examples, tests (done)

- `@jobflow/sdk` with typed jobs, retries, idempotency keys, pagination helpers
- Example email, image and report handlers, producer script
- Unit tests; API integration tests including tenant isolation; system tests for the
  job lifecycle and failure cases (killed worker, competing workers, Redis and
  Postgres connection loss, graceful shutdown, duplicate schedulers, crash between
  commit and enqueue)

## Phase 5: Dashboard (done)

- Angular 20 standalone components with signals, Tailwind, Lucide, Chart.js
- Overview, applications and keys, queues, jobs, workers, schedules, dead letter
  queue, settings (organization, members, roles, audit log, API help)
- Live updates over Socket.IO, dark mode, role-aware actions

## Phase 6: Delivery (done)

- Server and dashboard Dockerfiles, production and development Compose files,
  nginx front end, Prometheus config
- CI: format, lint, typecheck, unit tests, builds, integration tests against
  Postgres and Redis services, Docker image builds with a compose smoke test,
  dependency audit
- Benchmark tool, demo seed command

## Phase 7: Documentation (done)

- README, architecture with diagrams, ADRs, API notes, VPS deployment guide,
  development guide, contributing and security policy

## Hardening (second audit, see docs/FINAL_AUDIT.md)

- Organization invitations: hashed single-use tokens, expiry, revocation, email via
  SMTP, invite page in the dashboard
- OpenTelemetry tracing in the API, worker and scheduler; trace context carried in the
  job data so a job's worker spans join the request that submitted it; Collector and
  Jaeger behind the `tracing` Compose profile
- Postgres row-level security on tenant tables, applied to every signed-in API request
  through a transaction-local role switch (ADR 0010)
- Playwright browser tests for the main dashboard flows, run in CI against the Compose
  stack
- Benchmark now samples backlog and per-service CPU/memory and can measure a backlog
  drain; a recorded run on a 4-vCPU VM is in docs/benchmarks
- Portfolio docs: system design, interview guide (moved to docs/), README screenshots
  taken from a running stack, failure-recovery and deployment sections
