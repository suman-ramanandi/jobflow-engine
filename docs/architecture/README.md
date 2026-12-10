# Architecture

JobFlow is a modular monolith split into three processes that share code through
`packages/shared` and one database schema in `packages/db`:

| Process   | Scales how                                     | Talks to                            |
| --------- | ---------------------------------------------- | ----------------------------------- |
| API       | horizontally, stateless                        | Postgres, Redis                     |
| Worker    | horizontally, one process per box or container | Redis (queues), Postgres (job rows) |
| Scheduler | run two for availability; work is deduplicated | Postgres, Redis                     |

Postgres is the source of truth. Redis holds the BullMQ queues (job ids and enough
to route them), locks, rate limiters and a pub/sub channel for live events. If Redis
is wiped, nothing is lost that can't be rebuilt from Postgres: the reconciler
re-enqueues jobs whose rows say they should be waiting.

## Components

```mermaid
flowchart TB
  subgraph browser[Browser]
    dash[Dashboard SPA]
  end
  subgraph edge[nginx]
    static[static files]
    proxy[/api and /socket.io proxy/]
  end
  subgraph api[API instances]
    rest[REST controllers]
    gw[Socket.IO gateway]
    relay[Outbox relay]
  end
  subgraph workers[Workers]
    bw[BullMQ workers<br/>one per queue]
    proc[Processor<br/>claim, run, record]
    hb[Heartbeat + registry]
  end
  subgraph sched[Scheduler]
    js[Job schedulers<br/>cron + one-time]
    maint[Maintenance<br/>sweep, reconcile, retention]
  end
  pg[(Postgres)]
  rd[(Redis)]

  dash --> static
  dash --> proxy --> rest
  proxy --> gw
  rest --> pg
  rest -- enqueue, limits --> rd
  relay -- poll outbox --> pg
  relay -- publish --> rd
  rd -- subscribe --> gw
  bw <-- jobs --> rd
  proc --> pg
  hb --> pg
  js --> rd
  js --> pg
  maint --> pg
  maint --> rd
```

## Submitting a job

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant P as Postgres
  participant R as Redis
  C->>A: POST /jobs (Idempotency-Key)
  A->>P: BEGIN
  A->>P: idempotency record (unique key, request hash)
  A->>P: INSERT job (WAITING or DELAYED)
  A->>P: INSERT job_event + outbox_event
  A->>P: COMMIT
  A->>R: add to BullMQ queue q.<queueId> (jobId = job.id)
  A->>P: set enqueuedAt
  A-->>C: 201 job
```

Commit first, enqueue second. If the API dies between the two, the row has
`enqueuedAt = NULL` and the scheduler's reconcile task enqueues it about 30 seconds
later. Enqueuing twice is harmless because the BullMQ job id is the JobFlow job id.

## Job lifecycle

```mermaid
stateDiagram-v2
  [*] --> WAITING: submitted
  [*] --> DELAYED: delay / runAt
  DELAYED --> WAITING: delay elapsed
  WAITING --> ACTIVE: worker claims
  ACTIVE --> COMPLETED: handler returned
  ACTIVE --> RETRYING: failed, attempts left
  RETRYING --> ACTIVE: backoff elapsed
  ACTIVE --> FAILED: failed, no attempts left / permanent error
  ACTIVE --> STALLED: worker lock lost
  STALLED --> ACTIVE: picked up again
  STALLED --> FAILED: stalled too many times
  WAITING --> CANCELLED: cancel
  DELAYED --> CANCELLED: cancel
  RETRYING --> CANCELLED: cancel
  ACTIVE --> CANCELLED: cancel (signal aborted)
  FAILED --> WAITING: retry / DLQ retry
  COMPLETED --> [*]
  CANCELLED --> [*]
```

A job that ends in `FAILED` because it ran out of attempts, threw a permanent error,
had no handler, or stalled too often also gets `deadLetteredAt` and a
`deadLetterReason`. That is the dead letter queue: a view over failed jobs, not a
separate store, so history and payload stay attached. Replay creates a new job with
the same payload and `replayOfId` pointing back.

Every attempt is a `JobExecution` row (worker, start, end, duration, error, stack).
Every transition is a `JobEvent`.

## Worker lifecycle

```mermaid
stateDiagram-v2
  [*] --> ONLINE: register, start BullMQ workers
  ONLINE --> ONLINE: heartbeat every 5s,\nrefresh queue list every 10s
  ONLINE --> DRAINING: SIGTERM / SIGINT
  DRAINING --> OFFLINE: running jobs done or shutdown timeout
  ONLINE --> OFFLINE: missed heartbeats (scheduler sweep)
  OFFLINE --> [*]
```

Claiming is a guarded update: the processor moves the row to `ACTIVE` only if it is in
a claimable state, so a job that BullMQ hands to two workers (after a stall, say)
can't be recorded as running twice at once. If a worker dies, BullMQ notices the lock
expired at the next stalled check, the row goes to `STALLED`, and another worker
picks the job up. After `WORKER_MAX_STALLED_COUNT` stalls it is dead-lettered.

When Postgres is unreachable mid-job, the worker retries the write a few times, then
moves the BullMQ job back to delayed rather than losing the result or burning an
attempt on an infrastructure problem.

## Retries

```mermaid
flowchart LR
  fail[Handler throws] --> perm{Permanent?}
  perm -- yes --> dlq[FAILED + dead letter]
  perm -- no --> left{Attempts left?}
  left -- no --> dlq
  left -- yes --> delay[delay = backoff attempt<br/>fixed / exponential / custom<br/>capped, with jitter]
  delay --> retrying[RETRYING] --> again[runs again after delay]
```

Backoff is resolved per job (job options override queue defaults) and computed by the
same function in `packages/shared/src/backoff.ts` that the tests cover. Jitter is a
fraction (0.2 = plus or minus 20 percent) applied after the cap.

## Scheduling

Each schedule maps to a BullMQ job scheduler on the internal `schedules` queue, keyed
by schedule id. Any number of scheduler processes can run: BullMQ hands each tick to
exactly one of them, and the job the tick creates uses the idempotency key
`schedule:<id>:<tick>`, so even a tick processed twice creates one job. The
`sync-schedules` task reconciles Redis with the table every minute, so editing a
schedule while a scheduler is down still takes effect.

Cron expressions are evaluated in the schedule's IANA time zone. One-time schedules
are a single delayed job.

## Live events

```mermaid
sequenceDiagram
  participant W as Worker / API
  participant P as Postgres
  participant O as Outbox relay (any API)
  participant R as Redis pub/sub
  participant G as Gateways (every API)
  participant B as Browser
  W->>P: state change + outbox row, same transaction
  O->>P: lock, read batch (SKIP LOCKED), mark published
  O->>R: PUBLISH jobflow:events
  R->>G: message
  G->>B: emit to sockets in that organization's room, matching their filter
```

The outbox means an event is published if and only if the change committed. Every API
instance runs the relay, but a transaction-level advisory lock keeps only one of them
draining at a time. Every instance subscribes, so a browser can be connected to any of
them.

## Data model

```mermaid
erDiagram
  User ||--o{ OrganizationMember : ""
  Organization ||--o{ OrganizationMember : ""
  User ||--o{ RefreshToken : ""
  Organization ||--o{ Application : ""
  Application ||--o{ ApiKey : ""
  Application ||--o{ Queue : ""
  Queue ||--o{ Job : ""
  Queue ||--o{ Schedule : ""
  Schedule ||--o{ Job : "creates"
  Job ||--o{ JobExecution : ""
  Job ||--o{ JobEvent : ""
  Job |o--o{ Job : "replayOf"
  Organization ||--o{ AuditLog : ""
  Organization ||--o{ IdempotencyRecord : ""
```

`Worker`, `OutboxEvent` and `JobExecution.workerId` reference ids without foreign
keys: worker rows outlive and predate jobs, and published outbox rows are pruned by
the retention task.

Every tenant-owned row carries `organizationId` (and `applicationId` below the
application level), and every query goes through `tenantScope(principal)`, which adds
both. An API key's principal is pinned to its application, so a key can never reach
another application's queues even inside the same organization.

## Security notes

- Passwords: scrypt (N=2^17) with a per-user salt.
- Access tokens: short-lived JWTs kept in memory by the dashboard.
- Refresh tokens: random, stored as HMAC hashes, sent as an httpOnly SameSite=Strict
  cookie scoped to `/api/v1/auth`, rotated on every use. Reusing an old one revokes
  the whole family.
- API keys: `jf_<prefix>_<secret>`, stored as SHA-256, looked up by prefix, shown
  once. Rotation keeps the old key valid for a grace period.
- Audit log entries for auth, membership, key, queue and schedule changes, with IP,
  user agent and request id.
- Payloads and errors are not logged; log lines carry ids.
