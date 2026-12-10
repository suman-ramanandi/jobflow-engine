# JobFlow Engine

A self-hosted background job platform. Applications submit jobs over a REST API (or the
TypeScript SDK), workers you run pick them up from Redis, and everything that happens
to a job is recorded in Postgres so you can see it, retry it or replay it later from a
dashboard.

It's built for the boring-but-important parts: retries with backoff, timeouts, dead
letters, cron schedules that don't double fire when you run two schedulers, workers
that crash mid-job, tenants that must never see each other's data.

```mermaid
flowchart LR
  subgraph clients[Your services]
    sdk[SDK / REST client]
  end
  subgraph jobflow[JobFlow]
    web[Dashboard<br/>Angular + nginx]
    api[API<br/>NestJS]
    sched[Scheduler]
    workers[Workers<br/>your handlers]
  end
  pg[(Postgres<br/>source of truth)]
  redis[(Redis<br/>BullMQ + pub/sub)]

  sdk -- HTTPS + API key --> api
  web -- REST + Socket.IO --> api
  api --> pg
  api --> redis
  sched --> pg
  sched --> redis
  workers --> redis
  workers --> pg
```

## What's in the box

- **API** (`apps/api`): auth, organizations, roles and email invitations, applications
  and API keys, queues, jobs, schedules, dead letter queue, metrics, audit log, live
  events over Socket.IO. OpenAPI docs at `/api/docs`.
- **Worker runtime** (`apps/worker`): runs your handlers with per-queue concurrency,
  timeouts, cancellation, heartbeats, stalled-job recovery and graceful shutdown.
  Also usable as a library (`runWorker(handlers)`).
- **Scheduler** (`apps/scheduler`): fires cron and one-time schedules, plus the
  housekeeping jobs (offline worker sweep, enqueue reconciliation, retention).
- **Dashboard** (`apps/dashboard`): overview metrics, applications, queues, jobs,
  workers, schedules, dead letters, settings. Updates live.
- **SDK** (`packages/sdk`): `@jobflow/sdk`, a typed client with retries and
  idempotency keys built in.
- **Examples** (`examples`): email (nodemailer), image thumbnails (sharp) and a report
  worker, plus a producer script.
- **Benchmark** (`scripts/benchmark`): measures throughput, latency, backlog and
  resource use against a real stack. One recorded run, with its hardware, is in
  [docs/benchmarks](docs/benchmarks/2026-12-10-single-vm.md).

Under the hood: Postgres is the source of truth and Redis (BullMQ) only delivers jobs,
so a wiped Redis is rebuilt from Postgres; events go through a transactional outbox;
tenants are isolated in application code and again by Postgres row-level security; and
OpenTelemetry traces follow a job from the HTTP request into the worker. The
[system design](docs/SYSTEM_DESIGN.md) covers the reasoning and the failure modes.

## Screenshots

Taken from a local stack running the example handlers (`docs/images/`).

|                                                |                                                           |
| ---------------------------------------------- | --------------------------------------------------------- |
| ![Overview](docs/images/overview.png)          | ![Jobs](docs/images/jobs.png)                             |
| Overview: counts, throughput and latency, live | Jobs, filterable by status, queue and name                |
| ![Job detail](docs/images/job-detail.png)      | ![Dead letter queue](docs/images/dead-letter.png)         |
| A job's payload, result, attempts and timeline | Dead letters with their reason, retried singly or in bulk |
| ![Workers](docs/images/workers.png)            | ![Members](docs/images/members.png)                       |
| Workers with heartbeat and load                | Members, roles and pending invitations                    |

## Quick start (Docker)

You need Docker with Compose v2.

```sh
git clone https://github.com/suman-ramanandi/jobflow-engine.git
cd jobflow-engine
cp .env.example .env
# Set POSTGRES_PASSWORD, and generate the two JWT secrets:
#   openssl rand -base64 48
docker compose up -d --build
```

Open http://localhost:8080 and create an account. The first account you register owns
a fresh organization.

That starts Postgres, Redis, the API, one worker (running the example handlers),
the scheduler, the dashboard and Mailpit (http://localhost:8025, catches the example
emails). Add `--profile monitoring` for a Prometheus on http://localhost:9090, and
`--profile tracing` for an OpenTelemetry Collector and Jaeger (see [tracing](docs/operations/tracing.md)).

To get some data to look at:

```sh
docker compose exec -e DEMO_PASSWORD=pick-a-password api node apps/api/dist/scripts/seed-demo.js
```

This creates `demo@jobflow.local` with an application, the `email`, `images` and
`reports` queues, a nightly schedule and an API key (printed once).

More workers: `docker compose up -d --scale worker=4`.

## Submitting jobs

Create an application and an API key in the dashboard, then:

```ts
import { JobFlowClient } from '@jobflow/sdk';

const jobflow = new JobFlowClient({
  baseUrl: 'http://localhost:8080',
  apiKey: process.env.JOBFLOW_API_KEY,
});

const job = await jobflow.jobs.create({
  queue: 'email',
  name: 'send-welcome-email',
  payload: { email: 'ada@example.com', name: 'Ada' },
  options: { attempts: 5, priority: 80 },
});

const done = await jobflow.jobs.waitFor(job.id);
```

Or with curl:

```sh
curl -X POST http://localhost:8080/api/v1/jobs \
  -H "Authorization: Bearer $JOBFLOW_API_KEY" \
  -H "Idempotency-Key: signup-42" \
  -H "Content-Type: application/json" \
  -d '{"queue":"email","name":"send-welcome-email","payload":{"email":"ada@example.com"}}'
```

`Idempotency-Key` makes the call safe to repeat for 24 hours: the same key with the
same body returns the original job (with `Idempotent-Replayed: true`), the same key
with a different body is a 409. The SDK sends one automatically.

## Writing a worker

A handler is an async function. Return a JSON-serializable result, throw to fail.

```ts
import { PermanentJobError, runWorker, type JobHandler } from '@jobflow/worker';

const resizeImage: JobHandler<{ url: string }> = async ({ payload, signal, log }) => {
  const res = await fetch(payload.url, { signal });
  if (res.status === 404) throw new PermanentJobError('Image is gone'); // no retries
  if (!res.ok) throw new Error(`Fetch failed: ${res.status}`); // retried with backoff
  // ...
  return { bytes: Number(res.headers.get('content-length')) };
};

await runWorker({ 'resize-image': resizeImage });
```

Or point the stock worker at a module that exports `handlers`:

```sh
JOBFLOW_HANDLER_MODULES=./dist/handlers.js node apps/worker/dist/main.js
```

Things worth knowing:

- Delivery is **at least once**. A worker that dies after doing the work but before
  recording it means the job runs again. Make handlers idempotent (the job id is a
  good dedupe key). See [ADR 0004](docs/adr/0004-at-least-once-delivery.md).
- `signal` is aborted on timeout and on cancel. JavaScript can't kill a running
  function, so a handler that ignores the signal keeps running in the background
  after its job is marked failed. Pass the signal to anything that accepts one.
- Throw `PermanentJobError` when retrying can't help; the job skips straight to the
  dead letter queue.
- On SIGTERM the worker stops taking jobs and waits up to `WORKER_SHUTDOWN_TIMEOUT_MS`
  for running ones.

## When things fail

| What breaks                             | What JobFlow does                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| A worker dies mid-job                   | The lock expires, the attempt is marked stalled, another worker runs the job                       |
| A worker freezes and wakes up late      | Its result is discarded; only the current claim can record an outcome                              |
| The API dies between commit and enqueue | The scheduler re-enqueues the job within 30 s                                                      |
| Redis loses its data                    | The scheduler notices within 15 s and rebuilds queues, schedules and unfinished jobs from Postgres |
| Postgres blips during a job             | The worker retries recording the result for up to 2 minutes                                        |
| A handler keeps failing                 | Retries with backoff, then the dead letter queue with every attempt's error                        |

Each row has a test in `tests/system` except where the
[system design](docs/SYSTEM_DESIGN.md#failure-modes) says otherwise.

## Deployment

The Compose file is the reference deployment: one host, nginx in front, Postgres and
Redis in containers with volumes. [Deploying on an Ubuntu VPS](docs/deployment/ubuntu-vps.md)
walks through TLS, backups and upgrades. If you run Redis yourself, keep the settings
Compose uses (`noeviction` and AOF): an evicted key is a lost job or lock. Scale workers
with `docker compose up -d --scale worker=N`.

## Local development

Node 22 and pnpm 10 (`corepack enable`), plus Postgres 16 and Redis 7. The easiest way
to get the last two:

```sh
docker compose -f docker-compose.dev.yml up -d postgres redis mailpit
cp .env.example .env   # point DATABASE_URL at postgresql://jobflow:jobflow@localhost:5432/jobflow
pnpm install
pnpm build:packages
pnpm db:migrate
pnpm dev:api          # http://localhost:3000, docs at /api/docs
pnpm dev:worker
pnpm dev:scheduler
pnpm dev:dashboard    # http://localhost:4200
```

Or run all of it in containers with hot reload:
`docker compose -f docker-compose.dev.yml up --build`.

More in [docs/development](docs/development/README.md).

## Tests

```sh
pnpm test                         # unit tests, no services needed
pnpm test:integration             # API + full system tests, needs Postgres and Redis
pnpm --filter @jobflow/e2e e2e    # Playwright against a running stack (docker compose up)
```

Integration tests use the `jobflow_test` database (override with `TEST_DATABASE_URL`)
and Redis db 1. They refuse to run against a database whose name doesn't end in
`_test`, because they truncate it.

The system tests in `tests/system` run a real API and real workers and include the
failure cases: a worker killed mid-job, two workers racing for the same jobs, Redis
connections dropped, Postgres connections terminated, graceful shutdown with jobs in
flight, two schedulers firing the same schedule, and a crash between commit and
enqueue.

## Project layout

```
apps/
  api/          NestJS REST + Socket.IO API
  worker/       worker runtime (library + executable)
  scheduler/    cron/one-time schedules and maintenance
  dashboard/    Angular dashboard
packages/
  db/           Prisma schema, migrations, client
  shared/       code shared by api/worker/scheduler (backoff, events, outbox, BullMQ wiring)
  sdk/          @jobflow/sdk
  config/       shared tsconfig
examples/       example handlers and producer
e2e/            Playwright browser tests
scripts/benchmark/
tests/          system and failure tests
infrastructure/ Dockerfiles, nginx, Prometheus, OpenTelemetry Collector
docs/           architecture, ADRs, API notes, deployment
```

## Documentation

- [System design](docs/SYSTEM_DESIGN.md): goals, consistency, failure modes, limits
- [Architecture](docs/architecture/README.md): components, job and worker lifecycles,
  retries, data model, event flow
- [Decision records](docs/adr)
- [API notes](docs/api/README.md): auth, envelopes, errors, pagination, live events
- [Deploying on an Ubuntu VPS](docs/deployment/ubuntu-vps.md)
- [Tracing](docs/operations/tracing.md): OpenTelemetry setup and what the spans show
- [Development](docs/development/README.md)
- [Benchmark](scripts/benchmark/README.md) and a [recorded run](docs/benchmarks/2026-12-10-single-vm.md)
- [Engineering audit](docs/audit/ENGINEERING_AUDIT.md), with
  [security](docs/audit/SECURITY_AUDIT.md) and [scalability](docs/audit/SCALABILITY_AUDIT.md)
  follow-ups; the [final audit](docs/FINAL_AUDIT.md)
- [Interview guide](docs/INTERVIEW_GUIDE.md): the design questions and how to answer them
- [Build progress](BUILD_PROGRESS.md)

## Known limitations

- Queue concurrency is enforced globally through BullMQ, but each worker process also
  has its own `WORKER_CONCURRENCY` per queue; the lower of the two wins.
- Handler timeouts abort the signal and fail the job; they can't stop code that
  ignores the signal.
- The Docker images are built and smoke-tested in CI, and the browser tests run against
  them; the only load numbers are from one shared 4-vCPU VM, not a production setup.
- Shared (organization-less) workers' names and load are visible to every tenant.

## License

[MIT](LICENSE)
